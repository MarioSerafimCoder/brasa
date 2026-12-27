import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node:child_process";
import { mediaDiagnostics } from "./media-integrity.mjs";
import { probeMedia } from "./media-probe.mjs";
import { decideAutomaticTvPreparation, decideMediaStrategy, isCurrentProbe, isProbeStillValid, TV_PREPARATION_REVISION } from "./media-compatibility.mjs";
import { resolvePathInsideLibrary } from "./library-config.mjs";

export function createMediaQueue({ rootDir, store, getTools, resolveMedia, probe = probeMedia, spawnProcess = spawn, decideStrategy = decideMediaStrategy }) {
    const pending = [];
    const active = new Map();
    const submitting = new Set();
    let paused = false;
    const safeKey = (key) => String(key).replace(/[^a-zA-Z0-9._-]/g, "-");

    async function analyze(key, { prepare = false, automatic = false, priority = 0 } = {}) {
        return submit(key, async () => {
            const media = await resolveMedia(key);
            if (!media) throw new Error("Mídia não encontrada.");
            const original = resolveOriginal(media.originalPath);
            const tools = await getTools();
            if (!tools.ffprobeAvailable) throw new Error("FFprobe não está disponível.");
            await store.update(key, {
                mediaKey: key,
                mediaType: media.mediaType,
                mediaId: String(media.mediaId),
                originalPath: media.originalPath,
                status: "queued",
                automaticPreparation: automatic,
                ...(automatic && { tvPreparationRevision: TV_PREPARATION_REVISION }),
                strategy: "pending",
                progress: 0,
                error: "",
                createdAt: new Date().toISOString()
        });
        pending.push({ key, original, media, prepare, automatic, priority, kind: "analyze" });
        sortPending();
        schedule();
        return store.get(key);
        });
    }

    async function prepare(key, { priority = 10 } = {}) {
        return submit(key, async () => {
            const item = await store.get(key);
            const media = await resolveMedia(key);
            if (!media) throw new Error("Mídia não encontrada.");
            await store.update(key, { status: "queued", automaticPreparation: false, progress: 0, error: "" });
            pending.push({ key, original: resolveOriginal(media.originalPath), media, priority, kind: item?.probe ? "prepare" : "analyze", prepare: true });
            sortPending();
            schedule();
            return store.get(key);
        });
    }

    async function submit(key, enqueue) {
        if (submitting.has(key) || active.has(key) || pending.some((job) => job.key === key)) throw new Error("Este item já está na fila.");
        submitting.add(key);
        try { return await enqueue(); }
        finally { submitting.delete(key); }
    }

    function sortPending() {
        pending.sort((left, right) => Number(right.priority || 0) - Number(left.priority || 0));
    }

    function schedule() {
        if (paused || active.size) return;
        const job = pending.shift();
        if (!job) return;
        run(job).catch(error => console.error("BRasa mídia " + job.key + ": " + error.message)).finally(() => {
            active.delete(job.key);
            schedule();
        });
    }

    async function run(job) {
        active.set(job.key, { job, child: null, preempted: false, cancelled: false });
        try {
            let item = await store.get(job.key);
            let probeData = item?.probe;
            const stat = await retryFileOperation(() => fs.stat(job.original));
            const reusablePrepared = isProbeStillValid(item, stat) && await preparedExists(item);
            if (job.automatic) {
                await runAutomaticPreparation(job, item, stat, reusablePrepared);
                return;
            }
            if (!isCurrentProbe(item, stat)) {
                await store.update(job.key, { status: "analyzing", progress: 0 });
                const tools = await getTools();
                probeData = await probe(job.original, tools.ffprobePath);
                const settings = { ...(await store.settings()), hardwareAcceleration: tools.hardwareAcceleration };
                const decision = decideStrategy(probeData, settings);
                item = await store.update(job.key, {
                    probe: probeData,
                    ...(!reusablePrepared && { preparedPath: "", output: null }),
                    fingerprint: probeData.fingerprint,
                    strategy: decision.strategy,
                    reason: decision.reason,
                    decision,
                    status: reusablePrepared || decision.strategy === "direct-play" ? "ready" : decision.strategy === "corrupted" ? "corrupted" : "pending",
                    progress: reusablePrepared || decision.strategy === "direct-play" ? 100 : 0,
                    lastAnalyzedAt: new Date().toISOString()
                });
                if (item.status === "ready" || !job.prepare) return;
            }
            if (!job.prepare) {
                const decision = item.decision || decideStrategy(probeData, await store.settings());
                await store.update(job.key, {
                    status: decision.strategy === "direct-play" ? "ready" : decision.strategy === "corrupted" ? "corrupted" : "pending",
                    progress: decision.strategy === "direct-play" ? 100 : 0,
                    error: ""
                });
                return;
            }
            await prepareOutput(job.key, job.original, probeData, item.decision || decideStrategy(probeData, await store.settings()));
        } catch (error) {
            const cancelled = error.message === "cancelled";
            const preempted = error.message === "preempted";
            if (preempted) {
                if (job.prepare) {
                    if (job.automatic) job.priority = -100;
                    await store.update(job.key, { status: "queued", progress: 0, error: "" });
                    pending.push(job);
                    sortPending();
                } else {
                    await store.update(job.key, { status: "pending", progress: 0, error: "" });
                }
            } else {
                const damaged = error.code === "MEDIA_SOURCE_DAMAGED";
                await store.update(job.key, {
                    status: cancelled ? "cancelled" : damaged ? "corrupted" : "failed",
                    ...(damaged && { strategy: "corrupted", automaticPreparation: false, sourceEvidence: error.evidence }),
                    error: cancelled ? "Processamento cancelado." : error.message.slice(0, 500),
                    ...(cancelled && { automaticPreparation: false })
                });
            }
        }
    }

    async function runAutomaticPreparation(job, item, stat, reusablePrepared) {
        const tools = await getTools();
        const settings = await store.settings();
        let sourceProbe = item?.probe;
        if (!isCurrentProbe(item, stat)) {
            await store.update(job.key, { status: "analyzing", progress: 0, ...(!reusablePrepared && { preparedPath: "", output: null }) });
            sourceProbe = await probe(job.original, tools.ffprobePath);
        }
        const decision = decideAutomaticTvPreparation(sourceProbe, { ...settings, hardwareAcceleration: tools.hardwareAcceleration });
        const canReuse = reusablePrepared && item.output?.tvOptimized && decision.tvOptimized;
        const ready = canReuse || decision.strategy === "direct-play";
        await store.update(job.key, {
            probe: sourceProbe,
            fingerprint: sourceProbe.fingerprint,
            decision,
            strategy: decision.strategy,
            reason: decision.reason,
            status: ready ? "ready" : decision.strategy === "corrupted" ? "corrupted" : "pending",
            progress: ready ? 100 : 0,
            automaticPreparation: Boolean(decision.tvOptimized && !canReuse),
            lastAnalyzedAt: new Date().toISOString()
        });
        if (!decision.tvOptimized || canReuse) return;
        const entry = active.get(job.key);
        if (entry.cancelled) throw new Error("cancelled");
        if (entry.preempted) throw new Error("preempted");
        if (!settings.autoPrepare || !tools.ffmpegAvailable) return;
        await prepareOutput(job.key, job.original, sourceProbe, decision);
    }

    async function prepareOutput(key, original, probeData, decision) {
        if (["unsupported", "corrupted"].includes(decision.strategy)) throw new Error("Este arquivo não pode ser preparado automaticamente.");
        const tools = await getTools();
        if (!tools.ffmpegAvailable) throw new Error("FFmpeg não está disponível.");
        const settings = await store.settings();
        const estimatedSize = decision.videoAction === "copy"
            ? Number(probeData.size || 0) + (decision.audioAction === "copy" ? 0 : estimateTvBytes(probeData, 0))
            : estimateTvBytes(probeData, 3_000_000);
        await ensureSpace(settings, decision.tvOptimized ? estimatedSize : 0);
        const type = key.startsWith("episode:") ? "episodes" : "movies";
        const directory = path.join(rootDir, "data", "prepared-media", type);
        await fs.mkdir(directory, { recursive: true });
        const output = path.join(directory, `${safeKey(key)}.${decision.tvOptimized ? "tv" : "browser"}.mp4`);
        const partial = output + "." + process.pid + "." + Date.now() + ".part";
        const buildArgs = (plan) => plan.tvOptimized
            ? buildAutomaticTvPreparationArgs(original, partial, plan, probeData)
            : buildMediaPreparationArgs(original, partial, plan, settings);
        await store.update(key, { status: "processing", progress: 0, startedAt: new Date().toISOString() });
        let outputProbe;
        let sourceEvidence = "";
        let effectiveDecision = decision;
        try {
            try {
                sourceEvidence = await runFfmpeg(key, tools.ffmpegPath, buildArgs(decision), probeData.duration);
            } catch (error) {
                if (error.code === "MEDIA_SOURCE_DAMAGED" || ["cancelled", "preempted"].includes(error.message)) throw error;
                const hardwareFailure = ["h264_nvenc", "h264_qsv", "h264_amf"].includes(decision.videoAction);
                const muxFailure = decision.tvOptimized && decision.videoAction === "copy" &&
                    /muxing|writing trailer|non.monoton|invalid argument/i.test(error.message);
                if (!settings.cpuFallback || (!hardwareFailure && !muxFailure)) throw error;
                await retryFileOperation(() => fs.rm(partial, { force: true }));
                effectiveDecision = { ...decision, videoAction: "libx264", ...(muxFailure && { audioAction: "aac" }) };
                await store.update(key, { error: "Preparação inicial falhou. Tentando uma cópia com vídeo H.264 pela CPU." });
                sourceEvidence = await runFfmpeg(key, tools.ffmpegPath, buildArgs(effectiveDecision), probeData.duration);
            }
            if (decision.tvOptimized) {
                outputProbe = await retryFileOperation(() => probe(partial, tools.ffprobePath));
                if (outputProbe.video?.codec !== "h264" || Math.abs(outputProbe.duration - probeData.duration) > 2 ||
                    outputProbe.audioTracks.length !== probeData.audioTracks.length ||
                    outputProbe.subtitleTracks.length !== textSubtitles(probeData).length) {
                    if (sourceEvidence) throw damagedSource(sourceEvidence);
                    throw new Error("A cópia para TV ficou incompleta.");
                }
                if (!isProbeStillValid(probeData, await fs.stat(original))) throw new Error("O arquivo mudou durante a preparação para TV.");
            }
            const entry = active.get(key);
            if (entry.cancelled) throw new Error("cancelled");
            if (entry.preempted) throw new Error("preempted");
            await retryFileOperation(() => fs.rename(partial, output));
        } catch (error) {
            await retryFileOperation(() => fs.rm(partial, { force: true })).catch(() => {});
            throw error;
        }
        const stat = await retryFileOperation(() => fs.stat(output));
        await generateAssets(key, original, probeData, tools.ffmpegPath)
            .catch(error => console.warn("BRasa mídia " + key + ": extras indisponíveis (" + error.message + ")"));
        await store.update(key, {
            status: "ready",
            progress: 100,
            automaticPreparation: false,
            preparedPath: relative(output),
            output: {
                container: "mp4",
                videoCodec: effectiveDecision.videoAction === "copy" ? probeData.video.codec : "h264",
                audioCodec: effectiveDecision.audioAction === "copy" ? probeData.audioTracks[0]?.codec || "" : "aac",
                size: stat.size,
                ...(outputProbe && { tvOptimized: true, probe: outputProbe })
            },
            completedAt: new Date().toISOString(),
            error: "",
            sourceEvidence: ""
        });
    }

    function runFfmpeg(key, command, args, duration) {
        return new Promise((resolve, reject) => {
            const child = spawnProcess(command, args, { windowsHide: true, shell: false });
            const entry = active.get(key);
            entry.child = child;
            let buffer = "", lastSave = 0, lastError = "", sourceEvidence = "";
            child.stdout.on("data", (chunk) => {
                buffer += chunk;
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() || "";
                for (const line of lines) {
                    const [name, value] = line.split("=");
                    if (name !== "out_time_ms") continue;
                    const percent = Math.min(99, Math.max(0, Number(value) / 1e6 / duration * 100));
                    if (Date.now() - lastSave > 2000) {
                        lastSave = Date.now();
                        store.update(key, { progress: Number(percent.toFixed(1)) }).catch(() => {});
                    }
                }
            });
            child.stderr.on("data", (chunk) => {
                lastError = (lastError + chunk).slice(-4000);
                // Keep input corruption evidence even after FFmpeg prints its final muxing summary.
                sourceEvidence ||= mediaDiagnostics(lastError).evidence.find(line =>
                    /EBML|packet corrupt|error reading header|moov atom not found/i.test(line)) || "";
            });
            child.on("error", reject);
            child.on("close", (code) => {
                if (entry.cancelled) return reject(new Error("cancelled"));
                if (entry.preempted) return reject(new Error("preempted"));
                if (code === 0) return resolve(sourceEvidence);
                if (sourceEvidence) return reject(damagedSource(sourceEvidence));
                reject(new Error(lastError.slice(-800) || `FFmpeg terminou com código ${code}.`));
            });
        });
    }

    async function generateAssets(key, input, probeData, ffmpeg) {
        const settings = await store.settings();
        const base = safeKey(key);
        const seek = String(Math.max(10, probeData.duration * .2));
        const generated = { subtitles: [] };
        if (settings.generateThumbnails) {
            const kind = key.startsWith("episode:") ? "thumbnails" : "backdrops";
            const directory = path.join(rootDir, "data", "prepared-media", kind);
            const output = path.join(directory, `${base}.jpg`);
            await fs.mkdir(directory, { recursive: true });
            const size = key.startsWith("episode:") ? "640:360" : "1280:720";
            if (await spawnAndWait(ffmpeg, ["-y", "-ss", seek, "-i", input, "-frames:v", "1", "-vf", `scale=${size}:force_original_aspect_ratio=decrease,pad=${size}:(ow-iw)/2:(oh-ih)/2`, output]).then(() => true).catch(() => false)) generated[kind === "thumbnails" ? "thumbnail" : "backdrop"] = relative(output);
        }
        if (settings.extractSubtitles) {
            const tracks = probeData.subtitleTracks.filter((subtitle) => subtitle.extractable).slice(0, 4);
            const directory = path.join(rootDir, "data", "prepared-media", "subtitles");
            await fs.mkdir(directory, { recursive: true });
            for (const track of tracks) {
                const output = path.join(directory, `${base}-${track.language}-${track.index}.vtt`);
                if (await spawnAndWait(ffmpeg, ["-y", "-i", input, "-map", `0:${track.index}`, output]).then(() => true).catch(() => false)) generated.subtitles.push({ label: track.title || track.language, srclang: normalizeLanguage(track.language), src: relative(output), default: track.default, source: "embedded" });
            }
        }
        await store.update(key, generated);
    }

    function cancel(key) {
        const entry = active.get(key);
        if (entry) {
            entry.cancelled = true;
            entry.child?.kill("SIGKILL");
            return true;
        }
        const index = pending.findIndex((job) => job.key === key);
        if (index >= 0) {
            pending.splice(index, 1);
            store.update(key, { status: "cancelled", automaticPreparation: false });
            return true;
        }
        return false;
    }

    function prioritize(key, priority = 100, { prepare: requestedPrepare, preemptOther = false } = {}) {
        const requestedPriority = Number(priority || 0);
        const runningForKey = active.get(key);
        if (runningForKey) {
            runningForKey.job.priority = Math.max(Number(runningForKey.job.priority || 0), requestedPriority);
            if (requestedPrepare === false && runningForKey.job.prepare && !runningForKey.job.automatic) {
                runningForKey.job.prepare = false;
                if (runningForKey.child) {
                    runningForKey.preempted = true;
                    runningForKey.child.kill("SIGKILL");
                }
            }
            return true;
        }
        const job = pending.find((candidate) => candidate.key === key);
        if (job) {
            job.priority = Math.max(Number(job.priority || 0), requestedPriority);
            if (requestedPrepare === false && !job.automatic) job.prepare = false;
            sortPending();
        }
        const running = [...active.values()][0];
        if (running && running.job.key !== key && (job || preemptOther) && Number(running.job.priority || 0) <= requestedPriority) {
            if (running.job.automatic) running.preempted = true;
            else running.job.prepare = false;
            if (running.child) {
                running.preempted = true;
                running.child.kill("SIGKILL");
            }
        }
        return Boolean(job);
    }

    async function preparedExists(item) {
        if (!item?.preparedPath) return false;
        const file = path.resolve(rootDir, item.preparedPath);
        if (!insidePrepared(file)) return false;
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile() || !stat.size) return false;
        return !item.output?.tvOptimized || isProbeStillValid(item.output.probe, stat);
    }

    async function removePrepared(key) {
        if (active.has(key)) throw new Error("Cancele o processamento antes de remover.");
        const item = await store.get(key);
        if (item?.preparedPath) {
            const file = path.resolve(rootDir, item.preparedPath);
            if (!insidePrepared(file)) throw new Error("Caminho preparado inválido.");
            await fs.rm(file, { force: true });
        }
        return store.update(key, { preparedPath: "", status: item?.strategy === "direct-play" ? "ready" : "pending", progress: 0, output: null });
    }

    async function restore() {
        const state = await store.all();
        const settings = await store.settings();
        const tools = await getTools();
        paused = Boolean(settings.paused);
        if (!tools.ffprobeAvailable) {
            for (const item of Object.values(state.items || {})) if (/ffprobe/i.test(item.error || "") || ["queued", "analyzing"].includes(item.status)) await store.update(item.mediaKey, { status: "not-analyzed", error: "", progress: 0 });
            return;
        }
        for (const item of Object.values(state.items || {})) {
            if (!["queued", "analyzing", "processing", "finalizing"].includes(item.status) &&
                !(item.status === "pending" && item.automaticPreparation && settings.autoPrepare && tools.ffmpegAvailable)) continue;
            if (!await resolveMedia(item.mediaKey)) {
                await store.update(item.mediaKey, { status: "failed", progress: 0, error: "Mídia não encontrada." });
                continue;
            }
            const automatic = Boolean(settings.autoPrepare && item.automaticPreparation);
            await analyze(item.mediaKey, { prepare: automatic, automatic, priority: -100 }).catch((error) => console.error(`BRasa mídia ${item.mediaKey} restore ${new Date().toISOString()}:`, error.message));
        }
    }

    function normalizeLanguage(value) { return ({ por: "pt-br", pt: "pt-br", eng: "en", spa: "es" })[String(value).toLowerCase()] || String(value || "und").toLowerCase(); }
    function resolveOriginal(relativePath) { return resolvePathInsideLibrary(rootDir, relativePath).path; }
    function insidePrepared(file) { return file.startsWith(path.join(rootDir, "data", "prepared-media") + path.sep); }
    function relative(file) { return path.relative(rootDir, file).replace(/\\/g, "/"); }
    async function ensureSpace(settings, estimatedSize) {
        if (!fs.statfs) return;
        const directory = path.join(rootDir, "data", "prepared-media");
        await fs.mkdir(directory, { recursive: true });
        const stat = await fs.statfs(directory);
        const free = Number(stat.bavail) * Number(stat.bsize);
        if (free < Number(settings.minimumFreeGb ?? 5) * 1024 ** 3 + estimatedSize) {
            throw new Error("Espaço livre insuficiente para preparar a mídia.");
        }
        if (estimatedSize) {
            const paths = new Set(Object.values((await store.all()).items || {})
                .map(item => item.preparedPath && path.resolve(rootDir, item.preparedPath))
                .filter(file => file && insidePrepared(file)));
            let used = 0;
            for (const file of paths) {
                const info = await fs.stat(file).catch(error => {
                    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
                    throw error;
                });
                if (info?.isFile()) used += info.size;
            }
            if (used + estimatedSize > Number(settings.maxPreparedGb ?? 250) * 1024 ** 3) {
                throw new Error("O limite de espaço para mídias preparadas foi atingido.");
            }
        }
    }
    function spawnAndWait(command, args) { return new Promise((resolve, reject) => { const child = spawnProcess(command, args, { windowsHide: true, shell: false, stdio: "ignore" });child.on("error", reject);child.on("close", (code) => code === 0 ? resolve() : reject(new Error("Processo auxiliar falhou."))); }); }

    return {
        analyze,
        prepare,
        prioritize,
        cancel,
        retry: (key) => prepare(key, { priority: 20 }),
        removePrepared,
        restore,
        pause: () => { paused = true;store.setSettings({ paused: true }); },
        resume: () => { paused = false;store.setSettings({ paused: false });schedule(); },
        snapshot: () => ({ paused, queued: pending.map((job) => ({ mediaKey: job.key, type: job.kind, priority: job.priority, prepare: job.prepare })), active: [...active.values()].map((entry) => ({ mediaKey: entry.job.key, type: entry.job.kind, priority: entry.job.priority, prepare: entry.job.prepare })) })
    };
}

function damagedSource(evidence) {
    return Object.assign(new Error("O arquivo original contém dados danificados. Substitua-o por uma cópia íntegra."), {
        code: "MEDIA_SOURCE_DAMAGED", evidence
    });
}

async function retryFileOperation(operation) {
    for (let attempt = 0; ; attempt++) {
        try { return await operation(); }
        catch (error) {
            if (attempt >= 4 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
            await delay(150 * (attempt + 1));
        }
    }
}

function textSubtitles(probe) {
    return (probe.subtitleTracks || []).filter((track) => track.extractable || track.codec === "mov_text");
}

function estimateTvBytes(probe, videoBitrate) {
    return Math.ceil(probe.duration * (videoBitrate + 128_000 * (probe.audioTracks?.length || 0)) / 8);
}

function buildAutomaticTvPreparationArgs(input, output, decision, probe) {
    const encodeVideo = decision.videoAction !== "copy";
    const cuda = decision.videoAction === "h264_nvenc" && !decision.hdr;
    const args = ["-nostdin", "-y", ...(cuda ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []),
        "-i", input, "-map", `0:${probe.video.index}`, "-map", "0:a?", "-map_metadata", "0"];
    for (const track of textSubtitles(probe)) args.push("-map", `0:${track.index}`);
    args.push("-c:s", "mov_text");
    if (encodeVideo) {
        const { width, height } = probe.video;
        const scale = Math.min(1, 1920 / width, 1080 / height);
        const dimensions = `${Math.max(2, Math.floor(width * scale / 2) * 2)}:${Math.max(2, Math.floor(height * scale / 2) * 2)}`;
        const toneMap = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv";
        const filter = cuda ? `scale_cuda=${dimensions}:format=yuv420p:passthrough=0`
            : [decision.hdr && toneMap, `scale=${dimensions}`, "format=yuv420p"].filter(Boolean).join(",");
        args.push("-vf", filter, "-c:v", decision.videoAction, "-profile:v", "high",
            "-b:v", "2100k", "-maxrate", "2600k", "-bufsize", "4200k", "-g", "48", "-fpsmax", "30");
        if (decision.videoAction === "h264_nvenc") args.push("-preset", "p3", "-tune", "hq", "-rc", "vbr");
        if (decision.videoAction === "libx264") args.push("-preset", "fast", "-threads", "4");
        if (decision.hdr) args.push("-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709");
    } else args.push("-c:v", "copy");
    if (decision.audioAction === "copy") args.push("-c:a", "copy");
    else args.push("-c:a", "aac", "-ac", "2", "-b:a", "128k");
    return [...args, "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-f", "mp4", output];
}

export function buildMediaPreparationArgs(input, output, decision, settings) {
    const nvenc = decision.videoAction === "h264_nvenc" && decision.strategy === "video-transcode";
    const args = ["-y", ...(nvenc ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []), "-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "0"];
    if (decision.strategy === "remux") args.push("-c", "copy");
    else if (decision.strategy === "audio-transcode") args.push("-c:v", "copy", "-c:a", "aac", "-b:a", "256k");
    else {
        const quality = { economy: 26, balanced: 22, high: 18 }[settings.quality] || 22;
        if (nvenc) args.push("-vf", "scale_cuda=passthrough=0:format=yuv420p");
        args.push("-c:v", decision.videoAction || "libx264");
        if (decision.videoAction === "libx264") args.push("-preset", "medium", "-crf", String(quality), "-pix_fmt", "yuv420p");
        else if (nvenc) args.push("-preset", "p1", "-tune", "ll", "-rc", "vbr", "-cq", String(Math.max(quality, 24)), "-spatial-aq", "1");
        else args.push("-cq", String(quality), "-pix_fmt", "yuv420p");
        args.push("-c:a", "aac", "-b:a", "256k");
    }
    return [...args, "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-f", "mp4", output];
}
