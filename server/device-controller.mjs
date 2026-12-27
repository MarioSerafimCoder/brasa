import { ForbiddenError, NotFoundError } from "./app-errors.mjs";
import { isLoopbackAddress, isPrivateClientAddress } from "./network-access.mjs";
import { reconnectProof } from "./reconnect-proof.mjs";

export function createDeviceController({ pairing, auth, profileSessions, settingsStore, deviceStore, networkInfo, tvServices, updateService, networkDiagnostics, networkInspector, getPort = () => 4173, readBody, send }) {
    async function handle(request, response, url) {
        const path = decodeURIComponent(url.pathname), method = request.method;
        if (!isPrivateClientAddress(request.socket?.remoteAddress)) throw new ForbiddenError("O modo TV aceita somente dispositivos da rede privada.");
        const currentSettings = await settingsStore.load();
        if (!currentSettings.lanAccessEnabled && !isLoopbackAddress(request.socket?.remoteAddress)) throw new ForbiddenError("O acesso pela rede está desativado.");
        if (path === "/api/v1/bootstrap" && method === "GET") {
            const reconnect = request.headers["x-brasa-reconnect-nonce"] ? await reconnectProof(deviceStore, request) : null;
            response.setHeader("Cache-Control", "no-store");
            return success(response, {
                name: currentSettings.serverName || "BRasa", apiVersion: 1, serverVersion: "1.0.0",
                lanEnabled: currentSettings.lanAccessEnabled, pairingRequired: true,
                reconnectSupported: true, ...(reconnect && { reconnect }),
                capabilities: { pairing: true, profiles: true, catalog: true, homeRows: true, search: true, progressivePlayback: true, adaptiveHls: true, rangeRequests: true, subtitles: true, audioTracks: true, introEditing: true }
            });
        }
        if (path === "/api/device-pairing/start" && method === "POST") { const body = await readBody(request); return success(response, await pairing.start({ name: body.name, type: body.type, ip: request.socket?.remoteAddress || "" }), 201); }
        const pairingStatus = path.match(/^\/api\/device-pairing\/status\/([A-Za-z0-9_-]{12,80})$/);
        if (pairingStatus && method === "GET") return success(response, pairing.status(pairingStatus[1]));
        const androidUpdate=path==="/api/v1/android-tv/update",androidApk=path==="/api/v1/android-tv/update/apk";
        const networkRoute = path.startsWith("/api/v1/network/");
        if (!path.startsWith("/api/tv/") && !path.startsWith("/api/v1/tv/")&&!androidUpdate&&!androidApk&&!networkRoute) throw new NotFoundError("Rota de dispositivo não encontrada.");
        const device = await auth.requireDevice(request);
        const requireProfile = async (id) => {
            const profileId = auth.requireProfile(device, id);
            await profileSessions.requireProfile(device, profileId);
            return profileId;
        };
        if (path === "/api/v1/tv/profile-session") {
            if (method === "GET") return success(response, await profileSessions.status(device));
            if (method === "POST") return success(response, await profileSessions.select(device, await readBody(request)));
        }
        if (path === "/api/v1/tv/library/scan" && method === "POST") return success(response, tvServices.scan(), 202);
        if (path === "/api/v1/tv/library/scan" && method === "GET") return success(response, tvServices.scanStatus());
        if(androidUpdate&&method==="GET")return success(response,await updateService.check(request,device));
        if(androidApk&&["GET","HEAD"].includes(method))return updateService.download(request,response,device);
        if (path === "/api/v1/network/status" && method === "GET") return success(response, { server: await networkInspector.inspect(getPort()), firewall: await networkInspector.firewall(getPort()) });
        if (path === "/api/v1/network/interfaces" && method === "GET") return success(response, { active: await networkInspector.inspect(getPort()), addresses: networkInfo(getPort()) });
        if (path === "/api/v1/network/test" && method === "POST") return success(response, networkDiagnostics.start(device.id, await readBody(request)), 201);
        const networkTest = path.match(/^\/api\/v1\/network\/test\/([A-Za-z0-9_-]{12,80})(?:\/(stream|cancel))?$/);
        if (networkTest) { const [, id, action] = networkTest; if (method === "GET" && !action) return success(response, networkDiagnostics.status(id, device.id)); if (method === "GET" && action === "stream") return networkDiagnostics.stream(id, device.id, request, response); if (method === "POST" && action === "cancel") return success(response, networkDiagnostics.cancel(id, device.id)); }
        if (path === "/api/tv/session" && method === "POST") { const token = String(request.headers?.["x-brasa-device-token"] || ""); response.setHeader("Set-Cookie", `brasa_device_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`); return success(response, { authenticated: true, device }); }
        if (path === "/api/tv/profiles" && method === "GET") return success(response, await tvServices.profiles(device));
        if (path === "/api/tv/catalog" && method === "GET") { const profileId = await requireProfile(url.searchParams.get("profileId")); return success(response, await tvServices.catalog(device, profileId, null, url.searchParams.get("compact") === "1")); }
        if (path === "/api/v1/tv/home" && method === "GET") { const profileId = await requireProfile(url.searchParams.get("profileId")); return success(response, await tvServices.home(device, profileId, url.searchParams.get("compact") === "1")); }
        const homeRow = path.match(/^\/api\/v1\/tv\/home\/rows\/([a-zA-Z0-9_-]+)$/);
        if (homeRow && method === "GET") {
            const profileId = await requireProfile(url.searchParams.get("profileId"));
            const offset = Number(url.searchParams.get("offset"));
            return success(response, await tvServices.homeRow(device, profileId, homeRow[1],
                Number.isSafeInteger(offset) && offset >= 0 ? offset : 0));
        }
        const details = path.match(/^\/api\/v1\/tv\/details\/(series:[a-zA-Z0-9._-]+)$/);
        if (details && method === "GET") {
            const profileId = await requireProfile(url.searchParams.get("profileId"));
            const rawSeason = url.searchParams.get("season");
            const season = rawSeason === null ? null : Number(rawSeason);
            if (season !== null && (!Number.isSafeInteger(season) || season < 0)) throw new NotFoundError("Temporada indisponível.");
            return success(response, await tvServices.details(device, profileId, details[1], url.searchParams.get("paged") === "1", season));
        }
        if (path === "/api/v1/tv/search" && method === "GET") { const profileId = await requireProfile(url.searchParams.get("profileId")); return success(response, await tvServices.search(device, profileId, url.searchParams.get("q") || "")); }
        if (path === "/api/v1/tv/search-page" && method === "GET") {
            const profileId = await requireProfile(url.searchParams.get("profileId"));
            const rawOffset = Number(url.searchParams.get("offset"));
            const offset = Number.isSafeInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
            return success(response, await tvServices.search(device, profileId, url.searchParams.get("q") || "", { offset, limit: 24, compact: url.searchParams.get("compact") === "1" }));
        }
        if (path === "/api/v1/tv/kids/limits" && method === "GET") {
            await tvServices.checkUsage(await requireProfile(url.searchParams.get("profileId")), device.id, url.searchParams.get("mediaKey") || "");
            return success(response, { allowed: true });
        }
        const group = path.match(/^\/api\/v1\/tv\/kids\/groups\/([a-z0-9-]+)$/);
        if (group && method === "GET") return success(response, await tvServices.kidsGroup(device, await requireProfile(url.searchParams.get("profileId")), group[1]));
        if (path === "/api/v1/tv/kids/surprise" && method === "GET") return success(response, await tvServices.surprise(device, await requireProfile(url.searchParams.get("profileId"))));
        const intro = path.match(/^\/api\/v1\/tv\/intro\/(episode:[^/]+)$/);
        if (intro && method === "PUT") {
            const profileId = await requireProfile(url.searchParams.get("profileId"));
            return success(response, await tvServices.saveIntro(profileId, intro[1], await readBody(request)));
        }
        const playback = path.match(/^\/api\/v1\/tv\/playback\/(movie|episode|series):([^/]+)$/);
        const art = path.match(/^\/api\/v1\/tv\/art\/(episode:[^/]+)$/);
        if (art && ["GET", "HEAD"].includes(method)) {
            return tvServices.art(request, response, await requireProfile(url.searchParams.get("profileId")), art[1], url.searchParams.get("variant") === "backdrop");
        }
        const thumbnail = path.match(/^\/api\/v1\/tv\/thumbnail\/(movie|episode):([^/]+)$/);
        if (thumbnail && method === "GET") {
            const profileId = await requireProfile(url.searchParams.get("profileId"));
            return tvServices.thumbnail(request, response, profileId, `${thumbnail[1]}:${thumbnail[2]}`, url.searchParams.get("positionMs"), url.searchParams.get("allowGenerate") === "1");
        }
        const diagnostics = path.match(/^\/api\/v1\/tv\/playback-history(?:\/([a-f0-9-]{36}))?$/);
        if (diagnostics && ["GET", "POST"].includes(method)) {
            const profileId = await requireProfile(url.searchParams.get("profileId"));
            if (method === "POST" && !diagnostics[1]) return success(response, await tvServices.playbackDiagnostics.append(device, profileId, await readBody(request)));
            if (method === "GET") return success(response, await tvServices.playbackDiagnostics.read(device, profileId, diagnostics[1]));
        }
        if (playback && method === "GET") {
            const profileId = auth.requireProfile(device, url.searchParams.get("profileId"));
            const session = await profileSessions.requireProfile(device, profileId);
            await tvServices.checkUsage(profileId, device.id, `${playback[1]}:${playback[2]}`);
            const result = await tvServices.playback(device, profileId, `${playback[1]}:${playback[2]}`,
                playbackCapabilities(request.headers), fallbackMode(url.searchParams.get("fallback")),
                url.searchParams.get("prepare") !== "0", playbackPosition(url.searchParams.get("positionMs")));
            if (result.hlsSessionId && result.playbackUrl) profileSessions.grantPlayback(device, session, result.hlsSessionId);
            return success(response, result);
        }
        const progress = path.match(/^\/api\/tv\/profiles\/([a-z0-9-]+)\/progress\/(movie|episode):([^/]+)$/);
        if (progress) { const profileId = await requireProfile(progress[1]), mediaKey = `${progress[2]}:${progress[3]}`; if (method === "GET") return success(response, await tvServices.progress(profileId, mediaKey)); if (method === "PUT") return success(response, await tvServices.saveProgress(profileId, mediaKey, await readBody(request))); }
        const favorite = path.match(/^\/api\/tv\/profiles\/([a-z0-9-]+)\/favorites\/(movie|episode|series):([^/]+)$/);
        if (favorite && ["PUT", "DELETE"].includes(method)) { const profileId = await requireProfile(favorite[1]), mediaKey = `${favorite[2]}:${favorite[3]}`; return success(response, await tvServices.saveFavorite(profileId, mediaKey, method === "PUT")); }
        const signal = path.match(/^\/api\/v1\/tv\/profiles\/([a-z0-9-]+)\/actions\/(like|not-for-me|hide|dismiss-continue|mark-watched)\/(movie|episode|series):([^/]+)$/);
        if (signal && ["PUT", "DELETE"].includes(method)) { const profileId = await requireProfile(signal[1]), mediaKey = `${signal[3]}:${signal[4]}`; return success(response, await tvServices.saveSignal(profileId, mediaKey, signal[2], method === "PUT")); }
        const preferences = path.match(/^\/api\/v1\/tv\/profiles\/([a-z0-9-]+)\/preferences$/);
        if (preferences && method === "PUT") { const profileId = await requireProfile(preferences[1]); return success(response, await tvServices.savePreferences(profileId, await readBody(request))); }
        const personalization = path.match(/^\/api\/v1\/tv\/profiles\/([a-z0-9-]+)\/personalization$/);
        if (personalization && method === "DELETE") { const profileId = await requireProfile(personalization[1]); return success(response, await tvServices.resetPersonalization(profileId)); }
        const verifyPin = path.match(/^\/api\/tv\/profiles\/([a-z0-9-]+)\/verify-pin$/);
        if (verifyPin && method === "POST") {
            auth.requireProfile(device, verifyPin[1]);
            const { pin } = await readBody(request);
            return success(response, await profileSessions.select(device, { profileId: verifyPin[1], pin }, { legacy: true }));
        }
        const stream = path.match(/^\/api\/tv\/stream\/(movie|episode):([^/]+)$/);
        if (stream && ["GET", "HEAD"].includes(method)) {
            const profileId = auth.requireProfile(device, url.searchParams.get("profileId"));
            const session = await profileSessions.requireProfile(device, profileId);
            profileSessions.watchStream(device, session, response);
            return tvServices.stream(request, response, `${stream[1]}:${stream[2]}`, profileId,
                url.searchParams.get("source") || "", url.searchParams.get("revision") || "", device.id);
        }
        const hls = path.match(/^\/api\/v1\/tv\/hls\/([a-f0-9]{24})\/(.+)$/);
        if (hls && ["GET", "HEAD"].includes(method)) return tvServices.hls(request, response, await profileSessions.requirePlayback(device, hls[1]), device.id, hls[1], hls[2]);
        throw new NotFoundError("Recurso da TV não encontrado.");
    }
    const admin = {
        async network(port) { const settings = await settingsStore.load(); return { ...settings, enabled: settings.lanAccessEnabled, host: settings.lanAccessEnabled ? "0.0.0.0" : "127.0.0.1", port, addresses: networkInfo(port), activeInterface: await networkInspector.inspect(port), firewall: await networkInspector.firewall(port), restartRequired: false }; },
        async updateNetwork(input, port, currentHost) { const settings = await settingsStore.save(input); return { ...await this.network(port), restartRequired: (settings.lanAccessEnabled ? "0.0.0.0" : "127.0.0.1") !== currentHost }; },
        pairings: () => pairing.list(), approve: async (id, input) => pairing.approve(id, input.allowedProfileIds || []), reject: (id) => pairing.reject(id),
        devices: () => deviceStore.list(),updateStatus:()=>updateService.status(), updateDevice: async (id, input) => { profileSessions.forget(id); return deviceStore.update(id, input); }, revokeDevice: async (id) => { profileSessions.forget(id); return deviceStore.revoke(id); }, removeDevice: async (id) => { profileSessions.forget(id); return deviceStore.remove(id); }
    };
    return { handle, admin };
    function success(response, data, status = 200) { send(response, status, { ok: true, data }); }
}

function playbackCapabilities(headers = {}) {
    const list = (name) => String(headers[name] || "").slice(0, 512).split(",").map((value) => value.trim().toLowerCase()).filter((value) => /^[a-z0-9-]{2,32}$/.test(value)).slice(0, 32);
    const dimension = (name) => { const value=Number(headers[name] || 0);return Number.isSafeInteger(value) && value > 0 ? Math.min(16384, value) : 0; };
    const videoCapabilities = () => { try { const parsed=JSON.parse(String(headers["x-brasa-video-capabilities"] || "").slice(0,4096));return Array.isArray(parsed)?parsed.slice(0,16):[]; } catch { return []; } };
    return {
        containers: list("x-brasa-playback-containers"),
        videoCodecs: list("x-brasa-video-codecs"),
        audioCodecs: list("x-brasa-audio-codecs"),
        hdrTypes: list("x-brasa-hdr-types"),
        videoCapabilities: videoCapabilities(),
        maxWidth: dimension("x-brasa-max-video-width"),
        maxHeight: dimension("x-brasa-max-video-height"),
    };
}
function fallbackMode(value) { return ["transcode"].includes(String(value || "").toLowerCase()) ? "transcode" : ""; }
function playbackPosition(value) {
    if (value == null || value === "") return null;
    const position = Number(value);
    return Number.isFinite(position) ? Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.round(position))) : null;
}
