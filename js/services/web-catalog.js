let movies = [], series = [];
export let kidsGroups = [], collections = [];
let loaded;

export function loadWebCatalog() {
    if (!loaded) loaded = fetch("/api/web/catalog", { cache: "no-store" }).then(async response => {
        const data = response.ok ? await response.json() : {};
        movies = data.movies || [];
        series = data.series || [];
        collections = data.collections || [];
        kidsGroups = data.groups || [];
    }).catch(() => {});
    return loaded;
}
export const getMovies = () => movies;
export const getAvailableMovies = () => movies.filter(item => item.video && item.playable !== false && item.fileStatus !== "missing-file");
export const getMovieById = id => movies.find(item => String(item.id) === String(id));
export const getRecentlyAddedMovies = (limit = 4) => getAvailableMovies().sort((a, b) =>
    (Date.parse(b.addedAt) || 0) - (Date.parse(a.addedAt) || 0) || Number(b.id) - Number(a.id)).slice(0, limit);
export const getSeries = () => series;
export const getRecentlyAddedSeries = (limit = 12) => [...series].sort((a, b) =>
    (Date.parse(b.addedAt) || 0) - (Date.parse(a.addedAt) || 0)).slice(0, limit);
export const getSeriesById = id => series.find(item => String(item.id) === String(id));
export function getEpisodeById(id) {
    for (const parent of series) for (const season of parent.seasons || []) {
        const episode = season.episodes.find(candidate => String(candidate.id) === String(id));
        if (episode) return { ...episode, seriesId: parent.id, seriesTitle: parent.title, series: parent };
    }
    return null;
}
