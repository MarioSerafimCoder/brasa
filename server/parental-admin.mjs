import { NotFoundError, ValidationError } from "./app-errors.mjs";
import { normalizeKidsPolicy, publicProfile } from "./profile-contract.mjs";
import { authorizeMedia } from "./content-authorization.mjs";
import { normalizeKidsGroups } from "./kids-discovery.mjs";
import { parseContentRating } from "../js/utils/content-policy.js";

export function createParentalAdmin({ readUserState, queueUserStateWrite, transaction, tvLibraryCache, profileSessions, deviceStore, usage }) {
    function child(state, id) {
        const profile = state.profiles.find(item => item.id === id && item.kind === "kids");
        if (!profile) throw new NotFoundError("Perfil infantil não encontrado.");
        return profile;
    }

    async function settings() {
        const state = await readUserState();
        return {
            hasSharedCode: Boolean(state.parental?.pinHash),
            profiles: state.profiles.filter(profile => profile.kind === "kids").map(profile => {
                const { decisions, ...policy } = normalizeKidsPolicy(profile.kidsPolicy, profile.pinHash);
                return { ...publicProfile(profile), kidsPolicy: policy };
            }),
            devices: await deviceStore.list(),
            groups: normalizeKidsGroups(state.parental?.groups)
        };
    }

    async function content(id, filters = {}) {
        const [state, library] = await Promise.all([readUserState(), tvLibraryCache.load()]);
        const profile = child(state, id);
        const decisions = normalizeKidsPolicy(profile.kidsPolicy).decisions;
        const query = String(filters.query || "").trim().toLowerCase();
        const records = [
            ...library.movies.map(item => ({ key: `movie:${item.id}`, type: "movie", item })),
            ...library.series.map(item => ({ key: `series:${item.id}`, type: "series", item })),
            ...[...library.episodeById.values()].map(({ episode, series }) => ({
                key: `episode:${episode.id}`, type: "episode", item: episode, parentTitle: series.title
            }))
        ];
        const matches = records.filter(({ key, item, type, parentTitle }) => {
            if (filters.type && filters.type !== type) return false;
            if (filters.audience && filters.audience !== (item.audience || "general")) return false;
            if (filters.rating && filters.rating !== String(parseContentRating(item.contentRating).age ?? "unrated")) return false;
            if (filters.decision && filters.decision !== (decisions[key] || "pending")) return false;
            if (filters.metadata === "incomplete" && item.poster && item.overview && item.contentRating) return false;
            return !query || `${parentTitle || ""} ${item.title || ""}`.toLowerCase().includes(query);
        }).map(({ key, item, type, parentTitle }) => ({
            key, type, title: item.title, parentTitle, audience: item.audience || "general",
            rating: item.contentRating || "", decision: decisions[key] || "pending",
            ...authorizeMedia(library, key, profile)
        })).filter(record => filters.allowed !== "1" || record.allowed);
        matches.sort((a, b) => String(a.title).localeCompare(String(b.title), "pt-BR"));
        const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
        return { total: matches.length, page, items: matches.slice((page - 1) * 35, page * 35) };
    }

    async function decide(id, { keys, decision, confirmed } = {}) {
        if (!Array.isArray(keys) || !keys.length || keys.length > 100 || (keys.length > 1 && confirmed !== true) ||
            !["pending", "approved", "blocked", "exception"].includes(decision)) throw new ValidationError("Selecione os títulos e confirme a decisão.");
        return transaction(async () => {
            const [state, library] = await Promise.all([readUserState(), tvLibraryCache.load()]);
            const profile = child(state, id), policy = normalizeKidsPolicy(profile.kidsPolicy, profile.pinHash);
            for (const key of new Set(keys)) {
                const [type, mediaId] = String(key).split(":");
                const exists = type === "movie" ? library.movieById.has(mediaId) : type === "episode" ? library.episodeById.has(mediaId)
                    : type === "series" && library.series.some(item => String(item.id) === mediaId);
                if (!exists) throw new ValidationError("Um dos títulos não existe no catálogo.");
                if (decision === "pending") delete policy.decisions[key];
                else policy.decisions[key] = decision;
            }
            profile.kidsPolicy = policy;
            await queueUserStateWrite(state);
            return { changed: new Set(keys).size };
        });
    }

    async function groups(values) {
        const cleaned = normalizeKidsGroups(values);
        if (!Array.isArray(values) || values.length !== cleaned.length) throw new ValidationError("Revise os nomes e identificadores dos grupos.");
        return transaction(async () => {
            const state = await readUserState();
            state.parental = { ...state.parental, groups: cleaned };
            await queueUserStateWrite(state);
            return cleaned;
        });
    }

    async function monitoring(id) {
        const [state, library] = await Promise.all([readUserState(), tvLibraryCache.load()]);
        child(state, id);
        const watch = state.states[id] || {};
        const entries = Object.entries(watch.progress || {});
        const bySeries = new Map();
        const watchedDays = new Set();
        const recent = entries.filter(([, value]) => value.currentTime > 0 || value.completed).map(([key, value]) => {
            const [type, mediaId] = key.split(":");
            const series = type === "episode" ? library.episodeById.get(mediaId)?.series : null;
            const title = type === "episode" ? library.episodeById.get(mediaId)?.episode.title : library.movieById.get(mediaId)?.title;
            if (series) bySeries.set(series.title, (bySeries.get(series.title) || 0) + 1);
            if (value.updatedAt) watchedDays.add(value.updatedAt.slice(0, 10));
            return { key, title: title || "Título removido", series: series?.title || "", ...value };
        }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        return {
            recent: recent.slice(0, 12), filmsCompleted: recent.filter(item => item.key.startsWith("movie:") && item.completed).length,
            episodesWatched: recent.filter(item => item.key.startsWith("episode:") && item.completed).length,
            daysWithRecordedProgress: watchedDays.size,
            topSeries: [...bySeries].sort((a, b) => b[1] - a[1]).slice(0, 5)
        };
    }

    return { settings, content, decide, groups, monitoring, setCode: profileSessions.setSharedCode,
        extend: async id => { child(await readUserState(), id); return usage.extend(id, 15); }
    };
}
