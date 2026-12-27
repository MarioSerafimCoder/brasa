import { movieIdentities } from "./tv-movie-identity.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function createTvLibraryCache(rootDir, { checkIntervalMs = 500, now = () => Date.now(), importModule = (url) => import(url) } = {}) {
    const files = {
        movies: path.join(rootDir, "data", "movies.js"),
        series: path.join(rootDir, "data", "series.js"),
        collections: path.join(rootDir, "data", "collections.js")
    };
    const overridesPath = path.join(rootDir, "data", "admin-overrides.json");
    let checkedAt = 0, signature = "", value = null, loading = null;

    async function load() {
        const time = now();
        if (value && time - checkedAt < checkIntervalMs) return value;
        if (loading) return loading;
        loading = (async () => {
            checkedAt = time;
            try {
                return await refreshLibrary(time);
            } catch (error) {
                checkedAt = 0;
                if (value) return value;
                await delay(80);
                return refreshLibrary(now());
            }
        })().finally(() => { loading = null; });
        return loading;
    }

    async function refreshLibrary(loadedAt) {
        const stats = await Promise.all(Object.values(files).map((file) => fs.stat(file)));
        const overridesStat = await fs.stat(overridesPath).catch(error => { if (error.code !== "ENOENT") throw error; return null; });
        const nextSignature = [...stats, overridesStat].map(stat => stat ? `${stat.size}:${Math.round(stat.mtimeMs)}` : "").join("|");
        if (value && nextSignature === signature) return value;
        const [movieModule, seriesModule, collectionModule] = await Promise.all(
            Object.values(files).map((file, index) => importModule(`${pathToFileURL(file).href}?v=${encodeURIComponent(`${nextSignature}-${index}`)}`))
        );
        const overrides = overridesStat ? JSON.parse(await fs.readFile(overridesPath, "utf8")) : {};
        function apply(type, item) {
            const fields = overrides[`${type}:${item.id}`]?.fields;
            return fields ? { ...item, ...fields } : item;
        }
        const movies = movieModule.getMovies().map(movie => apply("movie", movie));
        const series = seriesModule.getSeries().map(show => ({
            ...apply("series", show),
            seasons: (show.seasons || []).map(season => ({
                ...season, episodes: (season.episodes || []).map(episode => apply("episode", episode))
            }))
        }));
        const movieById = new Map(movies.map((item) => [String(item.id), item]));
        const episodeRecords = series.flatMap((parent) => (parent.seasons || []).flatMap((season) =>
            (season.episodes || []).map((episode) => ({ episode, series: parent, season }))
        ));
        const episodeById = new Map(episodeRecords.map((record) => [String(record.episode.id), record]));
        signature = nextSignature;
        value = { movies, ...movieIdentities(movies), series, collections: collectionModule.collections || [], movieById, episodeById, loadedAt };
        return value;
    }

    function invalidate() { checkedAt = 0; signature = ""; }
    return { load, invalidate };
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
