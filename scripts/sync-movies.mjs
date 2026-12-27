import { generateEpisodeThumbnail } from "../server/episode-thumbnail.mjs";
import { createMovieArtwork } from "../server/sync-movie-artwork.mjs";
import { createCatalogWriter } from "../server/sync-catalog-writer.mjs";
import { createMovieScanner } from "../server/sync-movie-scanner.mjs";
export { parseMovieFileName } from "../server/sync-normalization.mjs";
import { parseMovieFileName, extractImdbId, createLocalMovieMetadata, assessMovieIdentification, formatRuntime, inferQuality, translateGenres, parseSubtitleLanguages, toWebVtt, hasSubtitleCue, normalizePath, slugify, sanitizeFileName, fileExists } from "../server/sync-normalization.mjs";
import { findMovieOnOmdb, fetchOmdb, findMovieOnTmdb, findOnTmdb, fetchTmdb, mergeMovieMetadata } from "../server/sync-metadata-providers.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { absoluteLibraryRoots, isProcessableVideo, VIDEO_EXTENSIONS } from "../server/library-config.mjs";
import { getMediaToolsStatus } from "../server/media-tools.mjs";
import { ensureEnvFile } from "./setup-env.mjs";
import { checkProviderHealth, saveProviderHealth } from "../server/provider-health.mjs";
import { createMetadataRetryStore } from "../server/metadata-retry-store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
await ensureEnvFile({ rootDir, quiet: true });
const libraryRoots = absoluteLibraryRoots(rootDir);
const movieSources = libraryRoots.filter((item) => item.type === "movie").map((item) => ({ dir: item.absolutePath, audience: item.audience }));
const seriesDirs = libraryRoots.filter((item) => item.type === "series").map((item) => ({ dir: item.absolutePath, kids: item.audience === "kids" }));
const moviesDir = movieSources.find((item) => item.audience === "general").dir;
const postersDir = path.join(rootDir, "assets", "posters");
const backdropsDir = path.join(rootDir, "assets", "backdrops");
const seriesPostersDir = path.join(rootDir, "assets", "series-posters");
const episodeThumbnailsDir = path.join(rootDir, "assets", "episode-thumbnails");
const subtitlesDir = path.join(rootDir, "assets", "subtitles");
const dataFile = path.join(rootDir, "data", "movies.js");
const seriesDataFile = path.join(rootDir, "data", "series.js");
const overridesFile = path.join(rootDir, "data", "movie-overrides.json");
const envFile = path.join(rootDir, ".env");

const videoExtensions = new Set(VIDEO_EXTENSIONS);
const args = new Set(process.argv.slice(2));
const isDryRun = args.has("--dry-run");
const forceMetadataRefresh = args.has("--refresh-metadata");
const seriesOnly = args.has("--series-only");
let mediaToolsPromise;
const { inspectMovieSources, listVideoFiles, listEmptyVideoFiles, resolveMovieAvailability } = createMovieScanner({ rootDir, movieSources });
const { writeMovies, writeSeries } = createCatalogWriter({ dataFile, seriesDataFile });
const { resolveMovieArtwork, downloadTmdbImage, resolvePoster } = createMovieArtwork({ rootDir, postersDir, backdropsDir, isDryRun });
export { resolveMovieAvailability };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();

async function main() {
    await loadEnv();
    const providerHealth = await saveProviderHealth(rootDir, await checkProviderHealth({
        omdbKey: getArgValue("--api-key") || process.env.OMDB_API_KEY,
        tmdbKey: process.env.TMDB_API_KEY,
        tmdbToken: process.env.TMDB_READ_TOKEN,
        openSubtitlesKey: getArgValue("--opensubtitles-api-key") || process.env.OPENSUBTITLES_API_KEY
    }));
    reportProviderHealth(providerHealth);
    const retryStore = createMetadataRetryStore(rootDir);
    if (!seriesOnly) await syncMovies({ providerHealth, retryStore });
    await syncSeries({ providerHealth, retryStore });
}

async function syncMovies({ providerHealth, retryStore }) {
    try {
        const omdbApiKey = providerHealth.providers.omdb.available ? getArgValue("--api-key") || process.env.OMDB_API_KEY : "";
        const tmdbCredentials = providerHealth.providers.tmdb.available ? { apiKey: process.env.TMDB_API_KEY || "", readToken: process.env.TMDB_READ_TOKEN || "" } : { apiKey: "", readToken: "" };
        const openSubtitlesApiKey = providerHealth.providers.openSubtitles.available ? getArgValue("--opensubtitles-api-key") || process.env.OPENSUBTITLES_API_KEY : "";
        const subtitleLanguages = parseSubtitleLanguages(process.env.SUBTITLE_LANGUAGES || "pt-br,en");
        const movies = await loadMovies();
        const adminOverrides = await loadAdminOverrides();
        let overrideChanged=false;movies.forEach((movie)=>{const fields=adminOverrides[`movie:${movie.id}`]?.fields||{};if(Object.entries(fields).some(([key,value])=>JSON.stringify(movie[key])!==JSON.stringify(value)))overrideChanged=true;Object.assign(movie,fields);});
        movies.forEach((movie)=>{ movie.audience=getMovieAudience(movie); });
        const overrides = await loadOverrides();
        const sourceAvailability = await inspectMovieSources();
        const videoFiles = await listVideoFiles(sourceAvailability);
        const emptyVideoFiles = await listEmptyVideoFiles(sourceAvailability);
        const knownVideos = new Map(
            movies
                .filter((movie) => movie.video)
                .map((movie) => [normalizePath(movie.video), movie])
        );

        let changed = overrideChanged;
        const added = [];
        const availablePaths = new Set(videoFiles.map((file) => normalizePath(file.assetPath)));
        const emptyPaths = new Set(emptyVideoFiles.map((file) => normalizePath(file.assetPath)));

        for (const movie of movies) {
            if (!movie.video) continue;
            const availability = resolveMovieAvailability(movie, { availablePaths, emptyPaths, sourceAvailability });
            if (movie.fileStatus !== availability.fileStatus || movie.playable !== availability.playable) {
                movie.fileStatus = availability.fileStatus;
                movie.playable = availability.playable;
                changed = true;
            }
        }

        const newFiles = videoFiles.filter((file) => {
            const videoPath = normalizePath(file.assetPath);
            return !knownVideos.has(videoPath);
        });
        const newEmptyFiles = emptyVideoFiles.filter((file) => !knownVideos.has(normalizePath(file.assetPath)));

        const recoveredMetadataProvider = providerHealth.recovered.some((name) => name === "omdb" || name === "tmdb");
        const refreshed = await refreshIncompleteMovies({ movies, videoFiles, overrides, adminOverrides, omdbApiKey, tmdbCredentials, retryStore, force: forceMetadataRefresh || recoveredMetadataProvider });
        if (refreshed > 0) changed = true;

        for (const file of videoFiles) {
            const movie = knownVideos.get(normalizePath(file.assetPath));
            if (!movie) continue;
            const modifiedAt = file.mtime?.toISOString?.() || "";
            if (movie.fileSize !== file.size || movie.fileModifiedAt !== modifiedAt) {
                movie.fileSize = file.size;
                movie.fileModifiedAt = modifiedAt;
                movie.lastIndexedAt = new Date().toISOString();
                changed = true;
            }
        }

        if (newFiles.length) {
            let nextId = movies.reduce((max, movie) => Math.max(max, Number(movie.id) || 0), 0) + 1;

            for (const file of newFiles) {
                try {
                    const parsed = parseMovieFileName(file.name);
                    console.log(`BRasa: filme novo encontrado: "${file.name}".`);
                    console.log(`BRasa: identificando "${parsed.title}"...`);
                    const fileImdbId = extractImdbId(file.name);
                    const override = { ...(overrides[file.name] || {}) };
                    if (!override.imdbId && fileImdbId) override.imdbId = fileImdbId;
                    let omdb = null;
                    if (omdbApiKey) {
                        try {
                            console.log(`BRasa: consultando OMDb para "${parsed.title}"...`);
                            omdb = await findMovieOnOmdb({ apiKey: omdbApiKey, parsed, override });
                        } catch (error) {
                            console.log(`BRasa: OMDb indisponivel para "${file.name}" (${error.message}).`);
                        }
                    }

                    let tmdb = null;
                    if (tmdbCredentials.apiKey || tmdbCredentials.readToken) {
                        try { tmdb = await findMovieOnTmdb({ credentials: tmdbCredentials, title: override.title || parsed.title, candidates: parsed.candidates, year: override.year || omdb?.Year || parsed.year, imdbId: omdb?.imdbID || override.imdbId, tmdbId: override.tmdbId }); }
                        catch (error) { console.log(`BRasa: TMDb indisponivel para "${file.name}" (${error.message}).`); }
                    }

                    const identification = !omdb && tmdb
                        ? { confidence: "medium", reason: "Metadados confirmados pelo TMDb.", status: "complete" }
                        : assessMovieIdentification({ omdb, parsed, override, fileImdbId });
                    const metadata = mergeMovieMetadata(omdb || createLocalMovieMetadata(parsed, override, fileImdbId), tmdb, parsed);
                    const canNormalize = Boolean(metadata.Title && metadata.Year && identification.confidence !== "unidentified");
                    const normalizedFile = file.audience === "kids" || !canNormalize ? file.name : await normalizeMovieFileName({
                        fileName: file.name,
                        title: metadata.Title,
                        year: metadata.Year,
                        imdbId: metadata.imdbID
                    });
                    const artwork = await resolveMovieArtwork({ omdb: metadata, tmdb, fileName: normalizedFile });
                    const movie = buildMovie({
                        id: nextId++, fileName: normalizedFile,
                        filePath: file.audience === "kids" || !canNormalize ? file.assetPath : toAssetPath(path.join(moviesDir, normalizedFile)),
                        audience: file.audience, addedAt: file.mtime?.toISOString?.() || new Date().toISOString(),
                        omdb: metadata, parsed, override: { ...override, backdrop: override.backdrop || artwork.backdrop }, poster: artwork.poster, identification, file
                    });
                    movies.push(movie);
                    added.push(movie);
                    const mediaKey = getRetryMediaKey(movie);
                    if (needsMetadataRefresh(movie)) await retryStore.fail(mediaKey, "metadata", "Metadados ou imagens ainda incompletos.");
                    else await retryStore.success(mediaKey, "metadata");
                    changed = true;
                    console.log(`BRasa: adicionado "${movie.title}" (${identification.confidence}; ${identification.reason}).`);
                } catch (error) {
                    console.log(`BRasa: falha isolada ao indexar "${file.name}" (${error.message}).`);
                }
            }
        }

        if (newEmptyFiles.length) {
            let nextId = movies.reduce((max, movie) => Math.max(max, Number(movie.id) || 0), 0) + 1;
            for (const file of newEmptyFiles) {
                try {
                    const parsed = parseMovieFileName(file.name);
                    const fileImdbId = extractImdbId(file.name);
                    const override = { ...(overrides[file.name] || {}), ...(fileImdbId ? { imdbId: fileImdbId } : {}) };
                    let tmdb = null;
                    if (tmdbCredentials.apiKey || tmdbCredentials.readToken) {
                        tmdb = await findMovieOnTmdb({ credentials: tmdbCredentials, title: parsed.title, year: parsed.year, imdbId: fileImdbId }).catch(() => null);
                    }
                    const local = createLocalMovieMetadata(parsed, override, fileImdbId);
                    const metadata = mergeMovieMetadata(local, tmdb, parsed);
                    const artwork = await resolveMovieArtwork({ omdb: metadata, tmdb, fileName: file.name });
                    const identification = assessMovieIdentification({ omdb: null, parsed, override, fileImdbId });
                    const movie = buildMovie({
                        id: nextId++, fileName: file.name, filePath: file.assetPath,
                        audience: file.audience, addedAt: file.mtime?.toISOString?.() || new Date().toISOString(),
                        omdb: metadata, parsed, override: { ...override, backdrop: artwork.backdrop },
                        poster: artwork.poster, identification, file
                    });
                    movie.fileStatus = "empty-file";
                    movie.playable = false;
                    movie.identificationReason = "Nome identificado, mas o arquivo de vídeo está vazio (0 bytes).";
                    movies.push(movie);
                    added.push(movie);
                    changed = true;
                    console.log(`BRasa: arquivo vazio catalogado para conferência: "${movie.title}".`);
                } catch (error) {
                    console.log(`BRasa: nao consegui catalogar o arquivo vazio "${file.name}" (${error.message}).`);
                }
            }
        }

        if (!newFiles.length && !newEmptyFiles.length) {
            console.log("BRasa: nenhum filme novo encontrado.");
        }

        const renamedMovies = await normalizeIndexedMovieFiles(movies);

        if (renamedMovies > 0) {
            changed = true;
            console.log(`BRasa: ${renamedMovies} arquivo(s) renomeado(s) para o padrao da biblioteca.`);
        }

        const downloadedSubtitles = await syncSubtitlesForMovies({
            movies,
            apiKey: openSubtitlesApiKey,
            languages: subtitleLanguages,
            retryStore,
            force: providerHealth.recovered.includes("openSubtitles")
        });

        if (downloadedSubtitles > 0) {
            changed = true;
        }

        if (!changed) {
            console.log("BRasa: nada para atualizar.");
            return;
        }

        if (isDryRun) {
            console.log("BRasa: dry-run ativo; data/movies.js nao foi alterado.");
            return;
        }

        await writeMovies(movies);

        if (added.length) {
            console.log(`BRasa: data/movies.js atualizado com ${added.length} filme(s).`);
        }

        if (downloadedSubtitles > 0) {
            console.log(`BRasa: ${downloadedSubtitles} legenda(s) vinculada(s).`);
        }
    } catch (error) {
        console.error("BRasa: erro ao sincronizar filmes.");
        console.error(error.message);
        process.exitCode = 1;
    }
}

async function normalizeIndexedMovieFiles(movies) {
    let renamed = 0;

    for (const movie of movies) {
        if (!movie.video || !movie.title || !movie.year || getMovieAudience(movie)==="kids") continue;

        const currentPath = path.join(rootDir, movie.video);
        if (!(await fileExists(currentPath))) continue;

        const nextFileName = await normalizeMovieFileName({
            fileName: path.basename(movie.video),
            title: movie.originalTitle || movie.title,
            year: movie.year,
            imdbId: movie.imdbId
        });

        const nextVideoPath = toAssetPath(path.join(moviesDir, nextFileName));

        if (normalizePath(movie.video) !== normalizePath(nextVideoPath)) {
            movie.video = nextVideoPath;
            renamed++;
        }
    }

    return renamed;
}

async function normalizeMovieFileName({ fileName, title, year, imdbId }) {
    if (!title || !year) return fileName;

    const extension = path.extname(fileName);
    const identity = imdbId ? ` [${imdbId}]` : "";
    const targetName = `${sanitizeFileName(title)} (${String(year).match(/\d{4}/)?.[0] || year})${identity}${extension}`;

    if (fileName === targetName) return fileName;

    const sourcePath = path.join(moviesDir, fileName);
    if (!(await fileExists(sourcePath))) return fileName;

    const targetNameAvailable = await getAvailableMovieFileName(targetName, fileName);

    if (targetNameAvailable === fileName) return fileName;
    if (isDryRun) return targetNameAvailable;

    const targetPath = path.join(moviesDir, targetNameAvailable);
    await fs.rename(sourcePath, targetPath);
    await renameMovieSidecars(sourcePath, targetPath);
    console.log(`BRasa: renomeado "${fileName}" -> "${targetNameAvailable}".`);

    return targetNameAvailable;
}

async function renameMovieSidecars(sourceVideo, targetVideo){const directory=path.dirname(sourceVideo),oldBase=path.basename(sourceVideo,path.extname(sourceVideo)),newBase=path.basename(targetVideo,path.extname(targetVideo)),entries=await fs.readdir(directory).catch(()=>[]);for(const entry of entries){const extension=path.extname(entry).toLowerCase();if(![".srt",".vtt"].includes(extension))continue;const stem=path.basename(entry,extension);if(stem!==oldBase&&!stem.startsWith(`${oldBase}.`))continue;const suffix=stem.slice(oldBase.length),target=path.join(directory,`${newBase}${suffix}${extension}`);if(await fileExists(target))continue;await fs.rename(path.join(directory,entry),target).catch((error)=>console.log(`BRasa: nao consegui renomear legenda local "${entry}" (${error.message}).`));}}

async function getAvailableMovieFileName(targetName, currentName) {
    const targetPath = path.join(moviesDir, targetName);

    if (targetName === currentName || !(await fileExists(targetPath))) {
        return targetName;
    }

    const extension = path.extname(targetName);
    const base = path.basename(targetName, extension);

    for (let index = 2; index < 100; index++) {
        const candidate = `${base} (${index})${extension}`;
        const candidatePath = path.join(moviesDir, candidate);

        if (candidate === currentName || !(await fileExists(candidatePath))) {
            return candidate;
        }
    }

    return currentName;
}

async function syncSubtitlesForMovies({ movies, apiKey, languages, retryStore, force = false }) {
    if (isDryRun) {
        console.log("BRasa: dry-run ativo; legendas não serão baixadas.");
        return 0;
    }
    const localMovies = movies.filter((movie) => movie.video && movie.playable !== false);
    let downloaded = 0;
    for (const movie of localMovies) downloaded += await importLocalSubtitles(movie, languages);
    const playableMovies = localMovies.filter((movie) => movie.imdbId);

    if (!playableMovies.length) return downloaded;

    if (!apiKey) {
        console.log("BRasa: OPENSUBTITLES_API_KEY ausente; legendas nao foram baixadas.");
        for (const movie of playableMovies) {
            const mediaKey = getRetryMediaKey(movie);
            if (await retryStore.due(mediaKey, "subtitles", { force })) await retryStore.fail(mediaKey, "subtitles", "OpenSubtitles indisponível ou não configurado.");
        }
        return downloaded;
    }

    for (const movie of playableMovies) {
        const mediaKey = getRetryMediaKey(movie);
        if (!(await retryStore.due(mediaKey, "subtitles", { force }))) continue;
        movie.subtitles = Array.isArray(movie.subtitles) ? movie.subtitles : [];

        for (const language of languages) {
            if (movie.subtitles.some((subtitle) => subtitle.srclang === language.code)) continue;

            console.log(`BRasa: buscando legendas ${language.label} para "${movie.title}"...`);
            const subtitleCandidates = await safeFindSubtitles({
                apiKey,
                imdbId: movie.imdbId,
                language: language.searchCode
            });

            if (!subtitleCandidates.length) {
                console.log(`BRasa: nenhuma legenda ${language.label} encontrada para "${movie.title}".`);
                continue;
            }

            let downloadedSubtitle = null;

            for (const subtitle of subtitleCandidates) {
                downloadedSubtitle = await safeDownloadSubtitle({
                    apiKey,
                    fileId: subtitle.fileId,
                    movie,
                    language
                });

                if (downloadedSubtitle) break;
            }

            if (!downloadedSubtitle) {
                console.log(`BRasa: as legendas ${language.label} encontradas para "${movie.title}" vieram vazias.`);
                continue;
            }

            movie.subtitles.push(downloadedSubtitle);
            downloaded++;
            console.log(`BRasa: legenda ${language.label} baixada para "${movie.title}".`);
        }

        movie.subtitles.sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
        const defaultSubtitle = movie.subtitles.find((subtitle) => subtitle.srclang === "pt-br") || movie.subtitles[0];
        movie.subtitles = movie.subtitles.map((subtitle) => ({
            ...subtitle,
            default: subtitle.src === defaultSubtitle?.src
        }));
        const hasPreferredSubtitle = languages.some((language) => movie.subtitles.some((subtitle) => subtitle.srclang === language.code));
        if (hasPreferredSubtitle) await retryStore.success(mediaKey, "subtitles");
        else await retryStore.fail(mediaKey, "subtitles", "Legenda preferida ainda não encontrada.");
    }

    return downloaded;
}

async function importLocalSubtitles(movie, languages) {
    if (isDryRun) return 0;
    const videoPath = path.join(rootDir, movie.video);
    const directory = path.dirname(videoPath);
    const base = path.basename(videoPath, path.extname(videoPath));
    const entries = await fs.readdir(directory).catch(() => []);
    movie.subtitles = Array.isArray(movie.subtitles) ? movie.subtitles : [];
    let imported = 0;
    for (const language of languages) {
        if (movie.subtitles.some((item) => item.srclang === language.code)) continue;
        const aliases = language.code === "pt-br" ? ["pt-br", "pt", "por", "pb"] : [language.code, language.searchCode];
        const localName = entries.find((entry) => {
            const extension = path.extname(entry).toLowerCase();
            if (![".srt", ".vtt"].includes(extension)) return false;
            const candidate = path.basename(entry, extension).toLowerCase();
            return aliases.some((alias) => candidate === `${base}.${alias}`.toLowerCase());
        });
        if (!localName) continue;
        const raw = await fs.readFile(path.join(directory, localName), "utf8");
        const vtt = toWebVtt(raw);
        if (!hasSubtitleCue(vtt)) continue;
        const relativePath = `assets/subtitles/${slugify(`${movie.id || `${movie.title}-${movie.year}`}-${language.code}`)}.vtt`;
        await fs.mkdir(subtitlesDir, { recursive: true });
        await fs.writeFile(path.join(rootDir, relativePath), vtt, "utf8");
        movie.subtitles.push({ label: language.label, srclang: language.code, src: relativePath, default: false, source: "local" });
        imported++;
        console.log(`BRasa: legenda local ${language.label} vinculada a "${movie.title}".`);
    }
    const preferred = movie.subtitles.find((item) => item.srclang === "pt-br") || movie.subtitles[0];
    movie.subtitles = movie.subtitles.map((item) => ({ ...item, default: item.src === preferred?.src }));
    return imported;
}

async function findSubtitles({ apiKey, imdbId, language }) {
    const url = new URL("https://api.opensubtitles.com/api/v1/subtitles");
    url.searchParams.set("imdb_id", imdbId);
    url.searchParams.set("languages", language);
    url.searchParams.set("order_by", "download_count");
    url.searchParams.set("order_direction", "desc");

    const data = await fetchOpenSubtitles(apiKey, url);
    return (data.data || [])
        .flatMap((item) => {
            return (item.attributes?.files || []).map((file) => ({
                fileId: file.file_id,
                release: item.attributes?.release || "",
                language: item.attributes?.language || language
            }));
        })
        .filter((subtitle) => subtitle.fileId)
        .slice(0, 8);
}

async function safeFindSubtitles(input){try{return await findSubtitles(input);}catch(error){console.log(`BRasa: OpenSubtitles indisponivel (${error.message}).`);return [];}}
async function safeDownloadSubtitle(input){try{return await downloadSubtitle(input);}catch(error){console.log(`BRasa: falha ao baixar legenda (${error.message}).`);return null;}}

async function downloadSubtitle({ apiKey, fileId, movie, language }) {
    const response = await fetch("https://api.opensubtitles.com/api/v1/download", {
        method: "POST",
        headers: openSubtitlesHeaders(apiKey),
        body: JSON.stringify({ file_id: fileId })
    });

    const data = await response.json();
    if (!response.ok) {
        const details = data.message || data.error || response.statusText;
        throw new Error(`OpenSubtitles download retornou HTTP ${response.status}. ${details}`);
    }

    if (!data.link) return null;

    const subtitleResponse = await fetch(data.link);
    if (!subtitleResponse.ok) {
        throw new Error(`Nao consegui baixar o arquivo de legenda HTTP ${subtitleResponse.status}.`);
    }

    const rawSubtitle = await subtitleResponse.text();
    const vtt = toWebVtt(rawSubtitle);

    if (!hasSubtitleCue(vtt)) {
        return null;
    }

    const slug = slugify(`${movie.title}-${movie.year}-${language.code}`);
    const relativePath = `assets/subtitles/${slug}.vtt`;
    const absolutePath = path.join(rootDir, relativePath);

    if (!isDryRun) {
        await fs.mkdir(subtitlesDir, { recursive: true });
        await fs.writeFile(absolutePath, vtt, "utf8");
    }

    return {
        label: language.label,
        srclang: language.code,
        src: relativePath,
        default: false
    };
}

async function fetchOpenSubtitles(apiKey, url) {
    const response = await fetch(url, {
        headers: openSubtitlesHeaders(apiKey)
    });

    const data = await response.json();
    if (!response.ok) {
        const details = data.message || data.error || response.statusText;
        throw new Error(`OpenSubtitles retornou HTTP ${response.status}. ${details}`);
    }

    return data;
}

function openSubtitlesHeaders(apiKey) {
    return {
        "Content-Type": "application/json",
        "Api-Key": apiKey,
        "User-Agent": "BRasa v1.0"
    };
}

async function loadEnv() {
    try {
        const content = await fs.readFile(envFile, "utf8");
        for (const line of content.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            const [key, ...valueParts] = trimmed.split("=");
            if (!key || process.env[key]) continue;
            process.env[key] = valueParts.join("=").trim();
        }
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}

async function loadMovies() {
    const content = await fs.readFile(dataFile, "utf8");
    const match = content.match(/const movies = (\[[\s\S]*?\]);/);
    if (!match) {
        throw new Error("Nao consegui localizar o array const movies em data/movies.js.");
    }

    return Function(`"use strict"; return ${match[1]};`)();
}

async function loadOverrides() {
    try {
        return JSON.parse(await fs.readFile(overridesFile, "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") return {};
        throw error;
    }
}

async function loadAdminOverrides(){try{return JSON.parse(await fs.readFile(path.join(rootDir,"data","admin-overrides.json"),"utf8"));}catch{return {};}}

async function refreshIncompleteMovies({ movies, videoFiles, overrides, adminOverrides, omdbApiKey, tmdbCredentials, retryStore, force = false }) {
    const providersAvailable = omdbApiKey || tmdbCredentials.apiKey || tmdbCredentials.readToken;
    const files = new Map(videoFiles.map((file) => [normalizePath(file.assetPath), file])); let refreshed = 0;
    for (const movie of movies) {
        const file = files.get(normalizePath(movie.video || ""));
        if (!file) continue;
        const missingArtwork = !(await hasArtwork(movie.poster)) || !(await hasArtwork(movie.backdrop));
        if (!needsMetadataRefresh(movie) && !missingArtwork) continue;
        const mediaKey = getRetryMediaKey(movie);
        if (!(await retryStore.due(mediaKey, "metadata", { force: force || Boolean(overrides[file.name]?.tmdbId && !movie.tmdbId) }))) continue;
        if (!providersAvailable) {
            if (!isDryRun) await retryStore.fail(mediaKey, "metadata", "Provedores de metadados indisponíveis ou não configurados.");
            continue;
        }
        movie.lastMetadataAttemptAt = new Date().toISOString();
        movie.lastMetadataAttemptConfigured = true;
        refreshed++;
        try {
            const parsed = parseMovieFileName(file.name), fileOverride = { ...(overrides[file.name] || {}), ...(movie.imdbId ? { imdbId: movie.imdbId } : {}) };
            console.log(`BRasa: reprocessando metadados de "${movie.title || parsed.title}"...`);
            let omdb = null, tmdb = null;
            if (omdbApiKey) omdb = await findMovieOnOmdb({ apiKey: omdbApiKey, parsed, override: fileOverride }).catch(() => null);
            if (tmdbCredentials.apiKey || tmdbCredentials.readToken) tmdb = await findMovieOnTmdb({
                credentials: tmdbCredentials, title: fileOverride.title || parsed.title,
                candidates: [...parsed.candidates, movie.title, movie.originalTitle],
                year: fileOverride.year || omdb?.Year || parsed.year || movie.year,
                imdbId: omdb?.imdbID || fileOverride.imdbId, tmdbId: fileOverride.tmdbId || movie.tmdbId
            }).catch(() => null);
            if (!omdb && !tmdb) { await retryStore.fail(mediaKey, "metadata", "Nenhum provedor retornou metadados."); continue; }
            const metadata = mergeMovieMetadata(omdb || createLocalMovieMetadata(parsed, fileOverride, movie.imdbId), tmdb, parsed), artwork = await resolveMovieArtwork({ omdb: metadata, tmdb, fileName: file.name }), manual = adminOverrides[`movie:${movie.id}`]?.fields || {};
            const automatic = { title: metadata.Title || movie.title, originalTitle: metadata.Title || movie.originalTitle, year: Number(String(metadata.Year || movie.year).match(/\d{4}/)?.[0] || 0), duration: formatRuntime(metadata.Runtime) || movie.duration, rating: Number.parseFloat(metadata.imdbRating) || movie.rating, contentRating: metadata.Rated && metadata.Rated !== "N/A" ? metadata.Rated : movie.contentRating, genres: translateGenres(metadata.Genre).length ? translateGenres(metadata.Genre) : movie.genres, overview: metadata.Plot && metadata.Plot !== "N/A" ? metadata.Plot : movie.overview, poster: artwork.poster || movie.poster, backdrop: artwork.backdrop || movie.backdrop, imdbId: metadata.imdbID || movie.imdbId, identificationConfidence: omdb ? "high" : "medium", identificationReason: omdb ? "Metadados confirmados pela OMDb." : "Metadados complementados pelo TMDb." };
            Object.assign(movie, automatic, manual);
            if (tmdb?.id) movie.tmdbId = tmdb.id;
            movie.metadataStatus = movie.title && movie.year && movie.overview && movie.poster ? "complete" : "incomplete";
            const nextName = file.audience === "kids" ? file.name : await normalizeMovieFileName({ fileName: file.name, title: movie.title, year: movie.year, imdbId: movie.imdbId });
            movie.video = file.audience === "kids" ? file.assetPath : toAssetPath(path.join(moviesDir, nextName));
            movie.lastIndexedAt = new Date().toISOString();
            const currentKey = getRetryMediaKey(movie);
            if (currentKey !== mediaKey) await retryStore.success(mediaKey, "metadata");
            if (needsMetadataRefresh(movie) || !(await hasArtwork(movie.poster)) || !(await hasArtwork(movie.backdrop))) {
                await retryStore.fail(currentKey, "metadata", "Metadados ou imagens ainda incompletos.");
            } else await retryStore.success(currentKey, "metadata");
            console.log(`BRasa: metadados atualizados para "${movie.title}".`);
        } catch (error) { await retryStore.fail(mediaKey, "metadata", error.message); console.log(`BRasa: reprocessamento parcial de "${movie.title}" (${error.message}).`); }
    }
    return refreshed;
}

function getRetryMediaKey(movie) { return movie.imdbId ? `movie:imdb:${movie.imdbId}` : `movie:file:${normalizePath(movie.video || movie.title || movie.id)}`; }

function hasOverview(overview) {
    const value = String(overview || "").trim();
    return Boolean(value && !/^(?:N\/A$|s[eé]rie local|Uma nova etapa da hist[oó]ria)/i.test(value));
}

async function hasArtwork(value) {
    if (!value) return false;
    if (/^https?:\/\//i.test(value)) return true;
    const stat = await fs.stat(path.join(rootDir, value)).catch(() => null);
    return Boolean(stat?.isFile() && stat.size > 0);
}

function reportProviderHealth(state) {
    const labels = { omdb: "OMDb", tmdb: "TMDb", openSubtitles: "OpenSubtitles" };
    for (const [name, provider] of Object.entries(state.providers)) {
        if (provider.available) continue;
        console.log(`BRasa: ${labels[name]} ${provider.configured ? "temporariamente indisponível" : "não configurado"}; a recuperação automática continuará em segundo plano.`);
    }
    if (state.recovered.length) console.log(`BRasa: serviço(s) recuperado(s): ${state.recovered.map((name) => labels[name]).join(", ")}. Reprocessando itens pendentes.`);
}

export function needsMetadataRefresh(movie) {
    const raw = /\b(?:web[- .]?dl|2160p|1080p|720p|x26[45]|hevc|hdr|\bdv\b|dual|5[._ ]1)\b/i.test(String(movie.title || ""));
    return raw || ["low", "unidentified"].includes(movie.identificationConfidence) || movie.metadataStatus === "incomplete" || (!movie.imdbId && !movie.tmdbId) || !movie.poster || !movie.backdrop || !hasOverview(movie.overview);
}

function buildMovie({ id, fileName, filePath, audience, addedAt, omdb, parsed, override, poster, identification, file }) {
    return {
        id,
        title: override.displayTitle || omdb.Title || parsed.title,
        originalTitle: omdb.Title || parsed.title,
        year: Number(omdb.Year?.match(/\d{4}/)?.[0] || parsed.year || 0),
        duration: formatRuntime(omdb.Runtime),
        rating: Number.parseFloat(omdb.imdbRating) || null,
        contentRating: override.contentRating || (omdb.Rated && omdb.Rated !== "N/A" ? omdb.Rated : ""),
        quality: inferQuality(fileName),
        genres: translateGenres(omdb.Genre),
        overview: override.overview || (omdb.Plot && omdb.Plot !== "N/A" ? omdb.Plot : ""),
        poster: override.poster || poster,
        backdrop: override.backdrop || "",
        video: filePath,
        audience: override.audience || audience || "general",
        addedAt,
        progress: 0,
        favorite: Boolean(override.favorite),
        featured: Boolean(override.featured),
        themes: Array.isArray(override.themes) ? override.themes : [],
        imdbId: omdb.imdbID || "",
        identificationConfidence: identification?.confidence || "high",
        identificationReason: identification?.reason || "Metadados existentes.",
        metadataStatus: identification?.status || "complete",
        fileSize: file?.size || 0,
        fileModifiedAt: file?.mtime?.toISOString?.() || "",
        lastIndexedAt: new Date().toISOString(),
        subtitles: []
    };
}

function getMovieAudience(movie){ return movie.audience || (movie.kids===true ? "kids" : "general"); }

async function syncSeries({ providerHealth, retryStore }) {
    try {
        const omdbApiKey = providerHealth.providers.omdb.available ? getArgValue("--api-key") || process.env.OMDB_API_KEY : "";
        const tmdbCredentials = providerHealth.providers.tmdb.available
            ? { apiKey: process.env.TMDB_API_KEY || "", readToken: process.env.TMDB_READ_TOKEN || "" }
            : { apiKey: "", readToken: "" };
        const adminOverrides = await loadAdminOverrides();
        const seriesOverrides = await loadSeriesOverrides();
        const series = await buildSeriesLibrary();
        const previous = await loadIndexedSeries();
        const previousById = new Map(previous.map((item) => [item.id, item]));
        for (const item of series) {
            restoreSeriesMetadata(item, previousById.get(item.id));
            const sharedFields = seriesOverrides[item.id] || {};
            const fields = adminOverrides[`series:${item.id}`]?.fields || {};
            for (const key of ["title", "originalTitle", "year", "imdbId", "tmdbId"]) {
                if (sharedFields[key] !== undefined) item[key] = sharedFields[key];
                if (fields[key] !== undefined) item[key] = fields[key];
            }
        }
        const force = forceMetadataRefresh || providerHealth.recovered.some((name) => name === "tmdb" || name === "omdb");
        const enriched = await hydrateSeriesMetadata(series, { omdbApiKey, tmdbCredentials, retryStore, force });
        for(const item of enriched){const seriesFields=adminOverrides[`series:${item.id}`]?.fields||{};Object.assign(item,seriesFields);for(const season of item.seasons||[])for(const episode of season.episodes||[])Object.assign(episode,seriesFields.audience?{audience:seriesFields.audience}:{},adminOverrides[`episode:${episode.id}`]?.fields||{});}

        if (isDryRun) {
            console.log(`BRasa: dry-run ativo; ${enriched.length} serie(s) detectada(s).`);
            return;
        }

        if (JSON.stringify(previous) !== JSON.stringify(enriched)) await writeSeries(enriched);
        const episodeCount = enriched.reduce((total, item) => total + item.episodeCount, 0);
        console.log(`BRasa: data/series.js atualizado com ${enriched.length} serie(s) e ${episodeCount} episodio(s).`);
    } catch (error) {
        console.error("BRasa: erro ao indexar series.");
        console.error(error.message);
        process.exitCode = 1;
    }
}

async function loadIndexedSeries() {
    const content = await fs.readFile(seriesDataFile, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
    });
    const match = content.match(/const seriesData = (\[[\s\S]*?\]);/);
    return match ? JSON.parse(match[1]) : [];
}

function restoreSeriesMetadata(item, previous) {
    if (!previous) return;
    for (const key of ["title", "originalTitle", "year", "imdbId", "tmdbId", "rating", "genres", "contentRating", "overview", "poster", "backdrop"]) {
        if (previous[key] !== undefined) item[key] = previous[key];
    }
    const episodes = new Map((previous.seasons || []).flatMap((season) => season.episodes || []).map((episode) => [episode.id, episode]));
    for (const episode of item.seasons.flatMap((season) => season.episodes)) {
        const indexed = episodes.get(episode.id);
        if (!indexed) continue;
        for (const key of ["tmdbId", "title", "overview", "durationMinutes", "thumbnail", "backdrop"]) {
            if (indexed[key] !== undefined) episode[key] = indexed[key];
        }
    }
}

async function loadSeriesOverrides() {
    try { return JSON.parse(await fs.readFile(path.join(rootDir, "data", "series-identities.json"), "utf8")); }
    catch { return {}; }
}

async function hydrateSeriesMetadata(series, { omdbApiKey, tmdbCredentials, retryStore, force }) {
    if (!series.length) return series;

    if (!omdbApiKey && !tmdbCredentials.apiKey && !tmdbCredentials.readToken) {
        console.log("BRasa: provedores de metadados ausentes; usando miniaturas extraidas dos episodios.");
    }

    for (const item of series) {
        const mediaKey = `series:${item.id}`;
        if (await needsSeriesMetadata(item)) {
            if (await retryStore.due(mediaKey, "metadata", { force })) {
                try {
                    const titles = seriesLookupTitles(item);
                    const tmdb = tmdbCredentials.apiKey || tmdbCredentials.readToken
                        ? await findOnTmdb({ media: "tv", credentials: tmdbCredentials, titles, year: item.year || /\((\d{4})\)$/.exec(item.title)?.[1], imdbId: item.imdbId, tmdbId: item.tmdbId }).catch(() => null)
                        : null;
                    if (tmdb) await applyTmdbSeriesMetadata(item, tmdb, tmdbCredentials);
                    if (omdbApiKey && (!hasOverview(item.overview) || !(await hasArtwork(item.poster)))) {
                        const omdb = await findSeriesOnOmdb({ apiKey: omdbApiKey, titles: tmdb ? [] : titles, imdbId: item.imdbId }).catch(() => null);
                        if (omdb) {
                            const poster = await resolveSeriesPoster(omdb, item).catch(() => "");
                            applySeriesMetadata(item, omdb, poster);
                        }
                    }
                    if (tmdb) console.log(`BRasa: metadados atualizados para a série "${item.title}".`);
                } catch (error) {
                    console.log(`BRasa: atualização parcial da série "${item.title}" (${error.message}).`);
                }
                if (!isDryRun) {
                    if (await needsSeriesMetadata(item)) await retryStore.fail(mediaKey, "metadata", "Capas, sinopses ou metadados de episódios ainda incompletos.");
                    else await retryStore.success(mediaKey, "metadata");
                }
            }
        } else if (!isDryRun) {
            await retryStore.success(mediaKey, "metadata");
        }
        await ensureLocalEpisodeMetadata(item);
    }

    return series;
}

async function needsSeriesMetadata(item) {
    return !hasOverview(item.overview) || !(await hasArtwork(item.poster)) || !(await hasArtwork(item.backdrop)) ||
        item.seasons.some((season) => season.episodes.some((episode) => !episode.tmdbId || !hasOverview(episode.overview)));
}

function seriesLookupTitles(item) {
    const titles = [item.title, item.originalTitle].filter(Boolean).map((title) => title.replace(/\s*\(\d{4}\)\s*$/, ""));
    const prefixes = item.seasons.flatMap((season) => season.episodes).map((episode) =>
        path.basename(episode.video).match(/^(.+?)[ ._-]+(?:[st]\d{1,2}e\d{1,3}|\d{1,2}x\d{1,3})\b/i)?.[1]?.replace(/[._]+/g, " ").trim()
    ).filter(Boolean);
    return [...new Set([...titles, ...prefixes])];
}

async function applyTmdbSeriesMetadata(item, tmdb, credentials) {
    item.tmdbId = tmdb.id;
    item.imdbId = item.imdbId || tmdb.external_ids?.imdb_id || "";
    item.title = tmdb.name || item.title;
    item.originalTitle = tmdb.original_name || item.originalTitle || item.title;
    item.year = Number(String(tmdb.first_air_date || "").slice(0, 4)) || Number(item.year) || null;
    item.rating = Number(tmdb.vote_average) || Number(item.rating) || null;
    item.genres = (tmdb.genres || []).map((genre) => genre.name).filter(Boolean);
    item.overview = tmdb.overview || item.overview;
    if (tmdb.poster_path) item.poster = await downloadTmdbImage(tmdb.poster_path, "poster", item.title, item.year).catch(() => "") || item.poster;
    if (tmdb.backdrop_path) item.backdrop = await downloadTmdbImage(tmdb.backdrop_path, "backdrop", item.title, item.year).catch(() => "") || item.backdrop;

    for (const season of item.seasons || []) {
        const seasonPt = await fetchTmdb(`/tv/${tmdb.id}/season/${season.seasonNumber}`, { language: "pt-BR" }, credentials).catch(() => null);
        const needsEnglish = season.episodes.some((episode) => !seasonPt?.episodes?.some((candidate) => candidate.episode_number === episode.episodeNumber && hasOverview(candidate.overview)));
        const seasonEn = needsEnglish
            ? await fetchTmdb(`/tv/${tmdb.id}/season/${season.seasonNumber}`, { language: "en-US" }, credentials).catch(() => null)
            : null;

        for (const episode of season.episodes || []) {
            const matchPt = (seasonPt?.episodes || []).find((candidate) => candidate.episode_number === episode.episodeNumber);
            const matchEn = (seasonEn?.episodes || []).find((candidate) => candidate.episode_number === episode.episodeNumber);
            const metadata = matchPt || matchEn;
            if (!metadata) continue;

            episode.tmdbId = metadata.id;
            episode.title = matchPt?.name || matchEn?.name || episode.title;
            if (hasOverview(matchPt?.overview || matchEn?.overview)) episode.overview = conciseEpisodeOverview(matchPt?.overview || matchEn?.overview);
            episode.durationMinutes = Number(metadata.runtime) || episode.durationMinutes || 0;
            if (metadata.still_path) {
                const target = episodeThumbnailPath(item, episode, metadata.id);
                const downloaded = await downloadEpisodeThumbnail(metadata.still_path, target).catch(() => "");
                if (downloaded) {
                    episode.thumbnail = downloaded;
                    episode.backdrop = downloaded;
                }
            }
        }
    }
}

function conciseEpisodeOverview(value) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (!text) return "";
    const firstSentence = text.match(/^.{40,240}?[.!?](?:\s|$)/)?.[0]?.trim() || text.slice(0, 237).trim().replace(/[,;:]?$/, "…");
    return firstSentence.length <= 240 ? firstSentence : `${firstSentence.slice(0, 237).trim()}…`;
}

function episodeThumbnailPath(item, episode, tmdbId) {
    const source = tmdbId ? `tmdb-${tmdbId}` : "scene-v2";
    return `assets/episode-thumbnails/${slugify(`${item.id}-s${episode.seasonNumber}-e${episode.episodeNumber}-${source}`)}.jpg`;
}

async function downloadEpisodeThumbnail(stillPath, relativePath) {
    const absolutePath = path.join(rootDir, relativePath);
    if (await fileExists(absolutePath)) return relativePath;
    if (isDryRun) return relativePath;
    const response = await fetch(`https://image.tmdb.org/t/p/w780${stillPath}`, { signal: AbortSignal.timeout(10_000) });
    const mime = response.headers.get("content-type") || "";
    if (!response.ok || !mime.startsWith("image/")) return "";
    await fs.mkdir(episodeThumbnailsDir, { recursive: true });
    await fs.writeFile(absolutePath, Buffer.from(await response.arrayBuffer()));
    return relativePath;
}

async function ensureLocalEpisodeMetadata(item) {
    for (const season of item.seasons || []) {
        for (const episode of season.episodes || []) {
            if (!hasOverview(episode.overview)) episode.overview = "";
            const expected = episodeThumbnailPath(item, episode);
            const current = await hasArtwork(episode.thumbnail) ? episode.thumbnail : await hasArtwork(expected) ? expected : "";
            episode.thumbnail = current || await extractEpisodeThumbnail(episode, expected);
            episode.backdrop = episode.thumbnail || episode.backdrop || item.backdrop || "";
        }
    }
}

async function extractEpisodeThumbnail(episode, relativePath) {
    if (isDryRun) return relativePath;
    mediaToolsPromise ||= getMediaToolsStatus(rootDir);
    const tools = await mediaToolsPromise;
    if (!tools.ffmpegAvailable || !episode.video) return "";
    return generateEpisodeThumbnail({ rootDir, episode, relativePath, ffmpegPath: tools.ffmpegPath, ffprobePath: tools.ffprobePath });
}


async function findSeriesOnOmdb({ apiKey, titles, imdbId = "" }) {
    if (imdbId) {
        const identified = await fetchOmdb(apiKey, {
            i: imdbId,
            plot: "full"
        });
        if (identified?.Type === "series") return identified;
        return null;
    }

    for (const title of titles) {
        const direct = await fetchOmdb(apiKey, { t: title, type: "series", plot: "full" });
        if (direct?.Type === "series" && slugify(direct.Title) === slugify(title)) return direct;
    }
    return null;
}

function applySeriesMetadata(item, omdb, poster) {
    item.originalTitle ||= omdb.Title && omdb.Title !== "N/A" ? omdb.Title : item.title;
    item.year ||= Number(String(omdb.Year || "").match(/\d{4}/)?.[0]) || null;
    item.rating ||= Number.parseFloat(omdb.imdbRating) || null;
    item.contentRating = omdb.Rated && omdb.Rated !== "N/A" ? omdb.Rated : item.contentRating;
    if (!item.genres.length) item.genres = translateGenres(omdb.Genre);
    if (!hasOverview(item.overview) && hasOverview(omdb.Plot)) item.overview = omdb.Plot;
    item.poster = poster || item.poster;
    item.imdbId = omdb.imdbID || "";
}

async function resolveSeriesPoster(omdb, item) {
    if (!omdb.Poster || omdb.Poster === "N/A") return "";

    const slug = slugify(`${omdb.Title || item.title}-${omdb.Year || "series"}`);
    const extension = path.extname(new URL(omdb.Poster).pathname) || ".jpg";
    const relativePath = `assets/series-posters/${slug}${extension}`;
    const absolutePath = path.join(rootDir, relativePath);

    if (await fileExists(absolutePath)) return relativePath;
    if (isDryRun) return relativePath;

    const response = await fetch(omdb.Poster, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
        console.log(`BRasa: nao consegui baixar poster de serie "${item.title}".`);
        return "";
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    await fs.mkdir(seriesPostersDir, { recursive: true });
    await fs.writeFile(absolutePath, bytes);
    return relativePath;
}

async function buildSeriesLibrary() {
    const groups = new Map();
    const ignoredEmptyEpisodes = [];

    for (const source of seriesDirs) {
        const { files, emptyFiles } = await listSeriesVideoFiles(source.dir);
        ignoredEmptyEpisodes.push(...emptyFiles);

        for (const file of files) {
            const parsed = parseSeriesFile(file, source);
            const key = `${source.kids ? "kids" : "series"}:${slugify(parsed.seriesTitle)}`;

            if (!groups.has(key)) {
                groups.set(key, {
                    id: slugify(parsed.seriesTitle),
                    title: parsed.seriesTitle,
                    type: "series",
                    kids: source.kids,
                    audience: source.kids ? "kids" : "general",
                    genres: [],
                    contentRating: "",
                    poster: "",
                    backdrop: "",
                    overview: "",
                    addedAt: parsed.addedAt,
                    seasons: []
                });
            }

            const series = groups.get(key);
            if (new Date(parsed.addedAt) > new Date(series.addedAt)) {
                series.addedAt = parsed.addedAt;
            }

            let season = series.seasons.find((item) => item.seasonNumber === parsed.seasonNumber);
            if (!season) {
                season = {
                    seasonNumber: parsed.seasonNumber,
                    episodes: []
                };
                series.seasons.push(season);
            }

            season.episodes.push(parsed.episode);
        }
    }

    const series = Array.from(groups.values())
        .map((item) => {
            item.seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);

            item.seasons.forEach((season) => {
                season.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber || a.title.localeCompare(b.title, "pt-BR"));
            });

            const flatEpisodes = item.seasons.flatMap((season) => season.episodes);
            flatEpisodes.forEach((episode, index) => {
                episode.nextEpisodeId = flatEpisodes[index + 1]?.id || "";
            });

            item.seasonCount = item.seasons.length;
            item.episodeCount = flatEpisodes.length;
            return item;
        })
        .filter((item) => item.episodeCount > 0)
        .sort((a, b) => new Date(b.addedAt) - new Date(a.addedAt) || a.title.localeCompare(b.title, "pt-BR"));

    const languages = parseSubtitleLanguages(process.env.SUBTITLE_LANGUAGES || "pt-br,en");
    for (const item of series) {
        for (const episode of item.seasons.flatMap((season) => season.episodes)) {
            await importLocalSubtitles(episode, languages);
        }
    }
    if (ignoredEmptyEpisodes.length) {
        console.log(`BRasa: ${ignoredEmptyEpisodes.length} episodio(s) ignorado(s) porque o arquivo está vazio (0 bytes).`);
        for (const file of ignoredEmptyEpisodes) {
            console.log(`BRasa: substitua o arquivo incompleto para ele entrar automaticamente no catálogo: "${file.relativePath}".`);
        }
    }
    return series;
}

async function listSeriesVideoFiles(baseDir) {
    if (!(await fileExists(baseDir))) return { files: [], emptyFiles: [] };

    const found = [];
    const emptyFiles = [];

    async function walk(currentDir) {
        const entries = await fs.readdir(currentDir, { withFileTypes: true });

        for (const entry of entries) {
            const fullPath = path.join(currentDir, entry.name);

            if (entry.isDirectory()) {
                await walk(fullPath);
                continue;
            }

            if (!entry.isFile()) continue;

            const stats = await fs.stat(fullPath);
            if (videoExtensions.has(path.extname(entry.name).toLowerCase()) && stats.size === 0) {
                emptyFiles.push({
                    absolutePath: fullPath,
                    relativePath: path.relative(baseDir, fullPath),
                    name: entry.name
                });
                continue;
            }
            if (!isProcessableVideo(entry.name, stats.size)) continue;
            found.push({
                absolutePath: fullPath,
                relativePath: path.relative(baseDir, fullPath),
                name: entry.name,
                mtime: stats.mtime
            });
        }
    }

    await walk(baseDir);
    return {
        files: found.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "pt-BR")),
        emptyFiles: emptyFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "pt-BR"))
    };
}

function parseSeriesFile(file, source) {
    const parts = file.relativePath.split(path.sep);
    const fileName = parts.at(-1);
    const baseName = path.basename(fileName, path.extname(fileName));
    const folderTitle = parts.length > 1 ? parts[0] : baseName;
    const seasonNumber = parseSeasonNumber(file.relativePath) || 1;
    const episodeNumber = parseEpisodeNumber(file.relativePath) || 1;
    const seriesTitle = cleanSeriesTitle(folderTitle || baseName);
    const episodeTitle = cleanEpisodeTitle(baseName, episodeNumber);
    const seriesId = slugify(seriesTitle);
    const episodeId = slugify(`${source.kids ? "kids" : "series"}-${seriesTitle}-s${seasonNumber}-e${episodeNumber}-${baseName}`);
    const episodeImageSlug = slugify(`${seriesId}-s${seasonNumber}-e${episodeNumber}`);

    return {
        seriesTitle,
        seasonNumber,
        addedAt: file.mtime.toISOString(),
        episode: {
            id: episodeId,
            seriesId,
            seasonNumber,
            episodeNumber,
            title: episodeTitle,
            video: toAssetPath(file.absolutePath),
            quality: inferQuality(fileName),
            audience: source.kids ? "kids" : "general",
            addedAt: file.mtime.toISOString(),
            progress: 0,
            subtitles: [],
            thumbnail: `assets/episode-thumbnails/${episodeImageSlug}.jpg`,
            backdrop: `assets/episode-backdrops/${episodeImageSlug}.jpg`
        }
    };
}

function parseSeasonNumber(value) {
    const normalized = value.replace(/\\/g, "/");
    const patterns = [
        /s(\d{1,2})\s*e\d{1,3}/i,
        /t(\d{1,2})\s*e\d{1,3}/i,
        /(\d{1,2})x\d{1,3}/i,
        /(?:season|temporada)\s*(\d{1,2})/i,
        /(\d{1,2})\s*(?:ª|a|º|o)?\s*temporada/i
    ];

    for (const pattern of patterns) {
        const match = normalized.match(pattern);
        if (match) return Number(match[1]);
    }

    return 0;
}

function parseEpisodeNumber(value) {
    const normalized = value.replace(/\\/g, "/");
    const patterns = [
        /s\d{1,2}\s*e(\d{1,3})/i,
        /t\d{1,2}\s*e(\d{1,3})/i,
        /\d{1,2}x(\d{1,3})/i,
        /(?:episode|episodio|episodio|ep)\s*(\d{1,3})/i,
        /(?:^|[^\d])e(\d{1,3})(?:[^\d]|$)/i
    ];

    for (const pattern of patterns) {
        const match = normalized.match(pattern);
        if (match) return Number(match[1]);
    }

    return 0;
}

function cleanSeriesTitle(value) {
    const cleaned = String(value)
        .replace(/[._]+/g, " ")
        .replace(/\s*[-–—]?\s*(?:season|temporada)\s*\d{1,2}\b.*$/i, "")
        .replace(/\s*[-–—]?\s*\d{1,2}\s*(?:ª|a|º|o)?\s*temporada\b.*$/i, "")
        .replace(/\s+/g, " ")
        .trim();

    return cleaned || "Serie";
}

function cleanEpisodeTitle(value, episodeNumber) {
    const cleaned = String(value)
        .replace(/[._]+/g, " ")
        .replace(/\bs\d{1,2}\s*e\d{1,3}\b/gi, " ")
        .replace(/\bt\d{1,2}\s*e\d{1,3}\b/gi, " ")
        .replace(/\b\d{1,2}x\d{1,3}\b/gi, " ")
        .replace(/\b(?:episode|episodio|ep)\s*\d{1,3}\b/gi, " ")
        .replace(/\b(4k|2160p|1080p|720p|bluray|brrip|webrip|web-dl|x264|x265|h264|h265|dublado|legendado|dual|audio)\b/gi, " ")
        .replace(/\[[^\]]*]|\([^)]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    return cleaned || `Episodio ${episodeNumber}`;
}

function toAssetPath(absolutePath) {
    return path.relative(rootDir, absolutePath).replace(/\\/g, "/");
}

function getArgValue(name) {
    const prefix = `${name}=`;
    const match = process.argv.find((arg) => arg.startsWith(prefix));
    return match ? match.slice(prefix.length) : "";
}
