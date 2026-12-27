import { contentDecision } from "../js/utils/content-policy.js";

export function mediaRecord(library, mediaKey) {
    const [type, id] = String(mediaKey).split(":");
    if (type === "movie") return { item: library.movieById.get(id), ancestors: [] };
    if (type === "series") return { item: library.series.find(series => String(series.id) === id), ancestors: [] };
    if (type === "episode") {
        const record = library.episodeById.get(id);
        if (record) return {
            item: record.episode,
            ancestors: [
                { key: `series:${record.series.id}`, item: record.series },
                ...(record.season ? [{ item: record.season }] : [])
            ]
        };
    }
    return { item: null, ancestors: [] };
}

export function authorizeMedia(library, mediaKey, profile, { playable = false } = {}) {
    const { item, ancestors } = mediaRecord(library, mediaKey);
    if (!mediaKey.startsWith("series:")) return contentDecision(item, profile, { key: mediaKey, ancestors, playable });
    return authorizeSeries(item, profile, { playable });
}

export function authorizeEpisode(episode, series, season, profile, { playable = false } = {}) {
    return contentDecision(episode, profile, {
        key: `episode:${episode.id}`, playable,
        ancestors: [{ key: `series:${series.id}`, item: series }, ...(season ? [{ item: season }] : [])]
    });
}

export function authorizeSeries(item, profile, { playable = false } = {}) {
    const decision = contentDecision(item, profile, { key: `series:${item?.id}`, playable });
    if (!item || profile?.kind !== "kids") return decision;
    if (["blocked", "adult-audience", "unavailable"].includes(decision.reason)) return decision;
    const someEpisode = (item.seasons || []).some(season => (season.episodes || []).some(episode =>
        authorizeEpisode(episode, item, season, profile, { playable }).allowed));
    return someEpisode ? { allowed: true, reason: "allowed-episodes", age: decision.age }
        : decision.allowed ? { allowed: false, reason: "no-episodes", age: decision.age } : decision;
}

export function filterAuthorizedState(state, allowedKeys, allowed = () => false) {
    const accepts = key => allowedKeys.has(key) || allowed(key);
    return {
        ...state,
        progress: Object.fromEntries(Object.entries(state.progress || {}).filter(([key]) => accepts(key))),
        favorites: (state.favorites || []).filter(key => accepts(key) || accepts(`movie:${key}`)),
        history: (state.history || []).filter(entry => accepts(entry.mediaKey)),
        completed: (state.completed || []).filter(accepts),
        activityEvents: (state.activityEvents || []).filter(entry => accepts(entry.mediaKey))
    };
}
