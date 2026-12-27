import { mergeMovieAliases, movieIdentityForProfile } from "./tv-movie-identity.mjs";
import { NotFoundError } from "./app-errors.mjs";
import { arrangeKidsRows, kidsGroups, matchKidsGroup } from "./kids-discovery.mjs";
import { contentDecision } from "../js/utils/content-policy.js";
import { authorizeEpisode, authorizeSeries, filterAuthorizedState } from "./content-authorization.mjs";
import { ForbiddenError } from "./app-errors.mjs";
import {
  publicProfile,
  publicProfiles,
  validateProfileState,
} from "./profile-contract.mjs";
import {
  normalizeTvCatalogItem,
  normalizeTvProfile,
  normalizeTvProgressMap,
} from "./tv-contract.mjs";
import { resolveTvCollectionMovies } from "./tv-collections.mjs";
import {
  buildPersonalizedHome,
  decorateSeriesContinuity,
  createTvSearchIndex,
  tvEpisodeSearchHint,
} from "./tv-personalization.mjs";

export function createTvCatalogService({ readUserState, tvLibraryCache, profileAccess = (device, profile) => !device.allowedProfileIds.length || device.allowedProfileIds.includes(profile.id) }) {
  const searchIndexes = new WeakMap();

  async function tvProfiles(device) {
    const state = await readUserState();
    return publicProfiles(state.profiles.filter(profile => profileAccess(device, profile))).map(normalizeTvProfile);
  }

  async function tvCatalog(device, profileId, state = null, compact = false) {
    state ||= await readUserState();
    const profile = state.profiles.find((item) => item.id === profileId);
    if (
      !profile ||
      (device.allowedProfileIds.length &&
        !device.allowedProfileIds.includes(profileId))
    )
      throw new ForbiddenError("Perfil não autorizado.");
    const library = await tvLibraryCache.load();
    const { canonicalMovies, aliases } = movieIdentityForProfile(library, profile);
    const profileState = mergeMovieAliases(validateProfileState(state.states[profileId] || {}), aliases);
    const availableMovies = canonicalMovies.filter(item => canTvAccess(item, profile));
    const movies = availableMovies.map((item) =>
      tvMovie(item, profileId, profileState),
    );
    const series = library.series
      .filter((item) => authorizeSeries(item, profile).allowed)
      .map((item) => tvSeries(item, profileId, profile, profileState));
    const collections = library.collections
      .filter((item) => item.banner)
      .map((collection) => ({
        id: collection.id,
        title: collection.title,
        subtitle: collection.subtitle || "",
        banner: collection.banner || "",
        items: resolveTvCollectionMovies(collection, availableMovies).map(
          (movie) => tvMovie(movie, profileId, profileState),
        ),
      }))
      .filter((collection) => collection.items.length);
    const allowedKeys = new Set([...movies.map(item => item.mediaKey), ...series.flatMap(item =>
      [item.mediaKey, ...item.seasons.flatMap(season => season.episodes.map(episode => episode.mediaKey))])]);
    const visibleState = profile.kind === "kids" ? filterAuthorizedState(profileState, allowedKeys) : profileState;
    return {
      profile: normalizeTvProfile(publicProfile(profile)),
      movies,
      series: compact ? series.map(compactItem) : series,
      collections,
      favorites: visibleState.favorites,
      progress: normalizeTvProgressMap(visibleState.progress),
      updatedAt: new Date().toISOString(),
    };
  }

  async function buildHome(device, profileId) {
    const state = await readUserState();
    const catalog = await tvCatalog(device, profileId, state);
    const library = await tvLibraryCache.load();
    const profile = state.profiles.find(item => item.id === profileId);
    const home = buildPersonalizedHome(
      catalog,
      mergeMovieAliases(validateProfileState(state.states[profileId] || {}), movieIdentityForProfile(library, profile).aliases),
    );
    if (catalog.profile.kind === "kids") {
      const groups = kidsGroups(catalog, state.parental?.groups);
      const all = [...catalog.movies, ...catalog.series];
      const recent = all.filter(item => item.addedAt).sort((a,b) => Date.parse(b.addedAt) - Date.parse(a.addedAt));
      const rows = [...home.rows,
        { id: "recent", type: "recent", title: "Novas aventuras", items: recent },
        { id: "movies", type: "movies", title: "Filmes", items: catalog.movies },
        { id: "series", type: "series", title: "Séries", items: catalog.series },
        ...catalog.collections.map(group => ({ id: `collection-${group.id}`, type: "collection", title: group.title, items: group.items }))
      ];
      home.rows = arrangeKidsRows(rows, groups);
    }
    return home;
  }

  function compactItem(item) {
    if (item.type !== "series") return item;
    const episodes = item.seasons.flatMap(season => season.episodes);
    const next = episodes.find(episode => episode.mediaKey === item.resumeMediaKey) || episodes[0];
    return { ...item, summary: true, seasons: next ? [{ seasonNumber: next.seasonNumber, episodes: [next] }] : [] };
  }

  async function tvHome(device, profileId, compact = false) {
    const startedAt = performance.now();
    const home = await buildHome(device, profileId);
    home.rows = home.rows.map(row => ({
      ...row,
      items: (compact || ["recent", "movies", "series"].includes(row.id) && home.profile.kind === "kids")
        ? row.items.slice(0, 24).map(item => compact ? compactItem(item) : item) : row.items
    }));
    return {
      ...home,
      metrics: {
        generatedMs: Math.round((performance.now() - startedAt) * 10) / 10,
        payloadBytes: Buffer.byteLength(JSON.stringify(home)),
      },
    };
  }

  async function tvHomeRow(device, profileId, rowId, offset) {
    const home = await buildHome(device, profileId);
    const row = home.rows.find(item => item.id === rowId);
    if (!row) throw new NotFoundError("Lista indisponível.");
    const end = offset + 24;
    return { ...row, items: row.items.slice(offset, end).map(compactItem), nextOffset: end < row.items.length ? end : null };
  }

  async function tvDetails(device, profileId, mediaKey, paged = false, requestedSeason = null) {
    const state = await readUserState();
    const profile = state.profiles.find(item => item.id === profileId && profileAccess(device, item));
    const library = await tvLibraryCache.load();
    const series = library.series.find(item => "series:" + item.id === mediaKey);
    if (!profile || !series || !authorizeSeries(series, profile).allowed) throw new NotFoundError("Série indisponível.");
    const details = tvSeries(series, profileId, profile, validateProfileState(state.states[profileId] || {}));
    if (!paged) return details;
    const continuation = details.seasons.flatMap(season => season.episodes).find(episode => episode.mediaKey === details.resumeMediaKey);
    const seasonNumber = requestedSeason ?? continuation?.seasonNumber ?? details.seasons[0]?.seasonNumber;
    if (requestedSeason !== null && !details.seasons.some(season => season.seasonNumber === requestedSeason))
      throw new NotFoundError("Temporada indisponível.");
    return {
      ...details,
      seasons: details.seasons.map(season => ({
        ...season,
        episodeCount: season.episodes.length,
        episodesLoaded: season.seasonNumber === seasonNumber,
        episodes: season.seasonNumber === seasonNumber ? season.episodes : season.episodes.filter(episode => episode === continuation)
      }))
    };
  }

  async function tvSearch(device, profileId, query, page = null) {
    const state = await readUserState();
    const profile = state.profiles.find((item) => item.id === profileId);
    if (!profile || (device.allowedProfileIds.length && !device.allowedProfileIds.includes(profileId))) {
      throw new ForbiddenError("Perfil não autorizado.");
    }
    const library = await tvLibraryCache.load();
    const identity = movieIdentityForProfile(library, profile);
    const separateIndex = identity.canonicalMovies !== library.canonicalMovies;
    let index = separateIndex ? null : searchIndexes.get(library);
    if (!index) {
      index = createTvSearchIndex({ movies: identity.canonicalMovies, series: library.series });
      if (!separateIndex) searchIndexes.set(library, index);
    }
    const results = index.query(String(query).slice(0, 200), ({ item, parent }) =>
      parent ? authorizeEpisode(item, parent, parent.seasons.find(season => season.seasonNumber === item.seasonNumber), profile).allowed :
        Array.isArray(item.seasons) ? authorizeSeries(item, profile).allowed : canTvAccess(item, profile));
    const profileState = mergeMovieAliases(validateProfileState(state.states[profileId] || {}), identity.aliases);
    const groupCards = profile.kind === "kids"
      ? kidsGroups(await tvCatalog(device, profileId), state.parental?.groups).filter(group => matchKidsGroup(group, query)).map(group => group.card)
      : [];
    const offset = page?.offset ?? 0;
    const limit = page?.limit ?? 80;
    const entries = [...groupCards.map(item => ({ item, type: item.type })), ...results];
    const items = entries.slice(offset, offset + limit).map(({ item, parent, type }) => {
      if (type === "kids-group") return item;
      if (parent) return { ...tvSeries(parent, profileId, profile, profileState), searchHint: tvEpisodeSearchHint(item) };
      return type === "series" ? tvSeries(item, profileId, profile, profileState) : tvMovie(item, profileId, profileState);
    });
    return page ? { items: page.compact ? items.map(compactItem) : items, nextOffset: offset + limit < entries.length ? offset + limit : null } : items;
  }

  async function tvKidsGroup(device, profileId, id) {
    const catalog = await tvCatalog(device, profileId);
    if (catalog.profile.kind !== "kids") throw new ForbiddenError("Selecione um perfil Kids.");
    const state = await readUserState();
    const group = kidsGroups(catalog, state.parental?.groups).find(value => value.id === id);
    if (!group) throw new ForbiddenError("Categoria indisponível para este perfil.");
    return { id: group.id, type: group.kind, title: group.name, items: group.items };
  }

  function canTvAccess(item, profile) {
    return Array.isArray(item?.seasons) ? authorizeSeries(item, profile).allowed : contentDecision(item, profile).allowed;
  }
  function tvMovie(item, profileId, state) {
    const mediaKey = `movie:${item.id}`;
    return normalizeTvCatalogItem({
      id: String(item.id),
      mediaKey,
      type: "movie",
      title: item.title,
      originalTitle: item.originalTitle,
      year: item.year,
      duration: item.duration,
      durationMinutes: durationMinutes(item),
      rating: item.rating,
      contentRating: item.contentRating,
      genres: item.genres || [],
      cast: item.cast || [],
      directors: item.directors || item.direction || [],
      themes: item.themes || item.keywords || [],
      franchise: item.franchise || "",
      overview: item.overview || "",
      poster: item.poster || "",
      backdrop: item.backdrop || item.poster || "",
      addedAt: item.addedAt || item.fileModifiedAt || item.lastIndexedAt || "",
      subtitles: item.subtitles || [],
      favorite:
        state.favorites.includes(mediaKey) ||
        state.favorites.includes(String(item.id)),
      reaction: state.ratings[mediaKey] || "",
      hiddenSuggestion: state.hiddenSuggestions.includes(mediaKey),
      progress: state.progress[mediaKey] || null,
      streamUrl: `/api/tv/stream/${encodeURIComponent(mediaKey)}?profileId=${encodeURIComponent(profileId)}`,
    });
  }
  function tvSeries(item, profileId, profile, state) {
    const mediaKey = `series:${item.id}`;
    return decorateSeriesContinuity(
      normalizeTvCatalogItem({
        id: String(item.id),
        mediaKey,
        type: "series",
        title: item.title,
        originalTitle: item.originalTitle,
        year: item.year,
        rating: item.rating,
        contentRating: item.contentRating,
        genres: item.genres || [],
        cast: item.cast || [],
        directors: item.directors || item.direction || [],
        themes: item.themes || item.keywords || [],
        franchise: item.franchise || "",
        overview: item.overview || "",
        poster: item.poster || "",
        backdrop: item.backdrop || item.poster || "",
        addedAt: item.addedAt || "",
        favorite:
          state.favorites.includes(mediaKey) ||
          state.favorites.includes(String(item.id)),
        reaction: state.ratings[mediaKey] || "",
        hiddenSuggestion: state.hiddenSuggestions.includes(mediaKey),
        seasons: (item.seasons || []).map((season) => ({
          seasonNumber: season.seasonNumber,
          episodes: (season.episodes || [])
            .filter((episode) => authorizeEpisode(episode, item, season, profile).allowed)
            .map((episode) => tvEpisode(episode, item, profileId, state)),
        })).filter((season) => profile.kind !== "kids" || season.episodes.length > 0),
      }),
    );
  }
  function tvEpisode(episode, series, profileId, state) {
    const mediaKey = `episode:${episode.id}`;
    const art = `/api/v1/tv/art/${encodeURIComponent(mediaKey)}?profileId=${encodeURIComponent(profileId)}`;
    return normalizeTvCatalogItem({
      id: String(episode.id),
      mediaKey,
      type: "episode",
      seriesId: String(series.id),
      title: episode.title,
      seasonNumber: episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
      contentRating: episode.contentRating || series.contentRating,
      duration: episode.duration,
      durationMinutes: durationMinutes(episode),
      overview: episode.overview || "",
      poster: episode.thumbnail ? art : series.poster || "",
      backdrop: episode.backdrop ? `${art}&variant=backdrop` : episode.thumbnail ? art : series.backdrop || "",
      addedAt: episode.addedAt || "",
      subtitles: episode.subtitles || [],
      reaction: state.ratings[mediaKey] || "",
      progress: state.progress[mediaKey] || null,
      streamUrl: `/api/tv/stream/${encodeURIComponent(mediaKey)}?profileId=${encodeURIComponent(profileId)}`,
    });
  }
  function durationMinutes(item) {
    const direct = Number(item?.durationMinutes);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
    const match = String(item?.duration || "").match(
      /(?:(\d+)\s*h)?\s*(?:(\d+)\s*min)?/i,
    );
    return match && (match[1] || match[2])
      ? Number(match[1] || 0) * 60 + Number(match[2] || 0)
      : null;
  }

  return {
    tvProfiles,
    tvCatalog,
    tvHome,
    tvHomeRow,
    tvDetails,
    tvSearch,
    tvKidsGroup,
    canTvAccess,
    tvMovie,
    tvSeries,
    tvEpisode,
  };
}
