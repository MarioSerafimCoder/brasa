// Aliases share a source and the same parental policy. Keep differing policies separate.
export function movieIdentities(movies, decisions = {}) {
    const groups = new Map(), aliases = new Map();
    for (const movie of movies) {
        if (movie.hidden === true || !movie.video || movie.fileStatus === "missing-file" ||
            movie.playable === false && movie.fileStatus !== "source-offline") continue;
        const key = JSON.stringify([
            movie.video.replaceAll("\\", "/").toLowerCase(),
            movie.audience || "", movie.kids === true, movie.contentRating || "", decisions["movie:" + movie.id] || ""
        ]);
        const list = groups.get(key) || [];
        list.push(movie);
        groups.set(key, list);
    }
    const canonicalMovies = [...groups.values()].map(group => {
        group.sort((a, b) => String(a.id).localeCompare(String(b.id), "en", { numeric: true }));
        const first = group[0];
        for (const alternate of group.slice(1)) aliases.set("movie:" + alternate.id, "movie:" + first.id);
        return first;
    });
    return { canonicalMovies, aliases };
}

export function movieIdentityForProfile(library, profile) {
    if (profile?.kind === "kids" && Object.keys(profile.kidsPolicy?.decisions || {}).length)
        return movieIdentities(library.movies, profile.kidsPolicy.decisions);
    return library.canonicalMovies ? library : movieIdentities(library.movies);
}

export function mergeMovieAliases(state, aliases) {
    if (!aliases?.size) return state;
    const keyFor = key => aliases.get(key) || key;
    const remap = keys => [...new Set(keys.map(keyFor))];
    const latest = (entries, timestamp) => {
        const result = {};
        for (const [key, value] of Object.entries(entries)) {
            const canonical = keyFor(key);
            if (!(canonical in result) || (Date.parse(timestamp(value)) || 0) >= (Date.parse(timestamp(result[canonical])) || 0))
                result[canonical] = key === canonical || !value?.mediaId ? value : { ...value, mediaId: canonical.slice(6) };
        }
        return result;
    };
    return {
        ...state,
        progress: latest(state.progress, value => value.updatedAt),
        continueDismissed: latest(state.continueDismissed, value => value),
        ratings: Object.fromEntries(Object.entries(state.ratings).map(([key, value]) => [keyFor(key), value])),
        favorites: [...new Set(state.favorites.map(key => aliases.get("movie:" + key) || keyFor(key)))],
        completed: remap(state.completed),
        hiddenSuggestions: remap(state.hiddenSuggestions),
        activityEvents: state.activityEvents.map(event => ({ ...event, mediaKey: keyFor(event.mediaKey) })),
        history: state.history.map(entry => ({ ...entry, mediaKey: keyFor(entry.mediaKey) }))
    };
}
