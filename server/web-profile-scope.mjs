import { kidsGroups } from "./kids-discovery.mjs";
import { resolveTvCollectionMovies } from "./tv-collections.mjs";
import crypto from "node:crypto";
import { ForbiddenError } from "./app-errors.mjs";
import { isLoopbackAddress } from "./network-access.mjs";
import { authorizeMedia, filterAuthorizedState } from "./content-authorization.mjs";

export function createWebProfileScope({ profiles, readUserState, tvLibraryCache }) {
    function device(request, response) {
        if (!isLoopbackAddress(request.socket?.remoteAddress)) return null;
        let id = /(?:^|;\s*)brasa_web=([a-f0-9]{48})(?:;|$)/.exec(request.headers.cookie || "")?.[1];
        if (!id && response) {
            id = crypto.randomBytes(24).toString("hex");
            response.setHeader("Set-Cookie", `brasa_web=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`);
        }
        return id ? { id: `web-${id}`, allowedProfileIds: [] } : null;
    }

    async function active(request) {
        const browser = device(request);
        if (!browser) return null;
        const { activeProfileId } = await profiles.status(browser);
        if (!activeProfileId) return null;
        try { await profiles.requireProfile(browser, activeProfileId); }
        catch (error) { if (error instanceof ForbiddenError) return null; throw error; }
        return (await readUserState()).profiles.find(profile => profile.id === activeProfileId) || null;
    }

    async function catalog(request) {
        const profile = await active(request);
        if (!profile) return { movies: [], series: [], collections: [] };
        const library = await tvLibraryCache.load();
        if (profile.kind !== "kids") return { movies: library.movies, series: library.series, collections: library.collections };
        const allows = key => authorizeMedia(library, key, profile).allowed;
        const movies = library.movies.filter(movie => allows(`movie:${movie.id}`)).map(movie => ({ ...movie, parentalAuthorized: true }));
        const series = library.series.filter(item => allows(`series:${item.id}`)).map(item => {
            const seasons = item.seasons.map(season => ({
                ...season,
                episodes: season.episodes.filter(episode => allows(`episode:${episode.id}`))
                    .map(episode => ({ ...episode, parentalAuthorized: true }))
            })).filter(season => season.episodes.length);
            const ordered = seasons.flatMap(season => season.episodes);
            ordered.forEach((episode, index) => { episode.nextEpisodeId = ordered[index + 1]?.id || ""; });
            return { ...item, parentalAuthorized: true, episodeCount: ordered.length, seasonCount: seasons.length, seasons };
        });
        const collections = library.collections.map(collection => ({
            ...collection, items: resolveTvCollectionMovies(collection, movies).map(movie => ({ ...movie, mediaKey: `movie:${movie.id}` }))
        })).filter(collection => collection.items.length);
        const state = await readUserState();
        const groups = kidsGroups({
            movies: movies.map(movie => ({ ...movie, type: "movie", mediaKey: `movie:${movie.id}` })),
            series: series.map(show => ({ ...show, type: "series", mediaKey: `series:${show.id}` })),
            collections
        }, state.parental?.groups);
        return { movies, series, collections, groups: groups.map(({ id, name, kind, card, items }) => ({
            id, name, kind, image: card.poster, items
        })) };
    }

    async function stateFor(profile, state) {
        if (profile.kind !== "kids") return state;
        const library = await tvLibraryCache.load();
        return filterAuthorizedState(state, new Set(), key => authorizeMedia(library, key, profile).allowed);
    }

    async function allowsAsset(profile, relativePath) {
        const library = await tvLibraryCache.load();
        const normalize = value => String(value || "").replaceAll("\\", "/").replace(/^\//, "").toLowerCase();
        const matches = item => [item.video, item.originalVideo, item.poster, item.backdrop, item.thumbnail,
            ...(item.subtitles || []).map(track => track.src)].some(value => normalize(value) === relativePath);
        return library.movies.some(item => matches(item) && authorizeMedia(library, `movie:${item.id}`, profile, { playable: true }).allowed)
            || library.series.some(item => matches(item) && authorizeMedia(library, `series:${item.id}`, profile, { playable: true }).allowed)
            || [...library.episodeById.values()].some(({ episode }) =>
                matches(episode) && authorizeMedia(library, `episode:${episode.id}`, profile, { playable: true }).allowed);
    }

    return { device, active, catalog, stateFor, allowsAsset };
}
