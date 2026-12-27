import { AppError } from "./app-errors.mjs";
import { normalizeKidsPolicy } from "./profile-contract.mjs";

const ZONE = "America/Sao_Paulo";
const dayFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE });
const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function unionIntervals(intervals) {
    const merged = [];
    for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0])) {
        const last = merged.at(-1);
        if (last && start <= last[1]) last[1] = Math.max(last[1], end);
        else merged.push([start, end]);
    }
    return merged;
}

export function playingIntervals(previous, events, now) {
    const intervals = [];
    let sample = previous;
    const finalElapsed = events.at(-1)?.elapsedMs || 0;
    for (const event of events) {
        if (sample && event.sequence <= sample.sequence) continue;
        if (["seek", "error", "source", "preparing"].includes(event.kind)) {
            sample = { sequence: event.sequence };
            continue;
        }
        const stopped = ["pause", "buffer_start", "ended"].includes(event.kind);
        if (!stopped && !["first_frame", "sample", "resume", "buffer_end"].includes(event.kind)) continue;
        const elapsed = event.elapsedMs - (sample?.elapsedMs ?? event.elapsedMs);
        const media = event.positionMs - (sample?.positionMs ?? event.positionMs);
        if (elapsed > 0 && elapsed <= 30_000 && media > 0 && media <= elapsed * 1.15) {
            const end = now - (finalElapsed - event.elapsedMs);
            intervals.push([end - Math.min(elapsed, media), end]);
        }
        sample = stopped ? { sequence: event.sequence } : { sequence: event.sequence, elapsedMs: event.elapsedMs, positionMs: event.positionMs };
    }
    return { intervals, sample };
}

export function createKidsUsage({ readUserState, queueUserStateWrite, transaction, now = Date.now }) {
    const watches = new Map();
    const sessionWindow = 90 * 60_000;

    async function check(profileId, deviceId, mediaKey = "", countEpisode = false, snapshot = null) {
        if (countEpisode) return transaction(async () => {
            const state = await readUserState();
            const session = validate(state, profileId, deviceId, mediaKey);
            if (!session) return;
            const active = Object.fromEntries(Object.entries(state.kidsEpisodeSessions || {})
                .filter(([, entry]) => now() - entry.lastActivity <= sessionWindow));
            const identity = profileId + ":" + deviceId;
            if (session.episodes.includes(mediaKey) && now() - session.lastActivity < 30_000) return;
            active[identity] = { episodes: [...new Set([...session.episodes, mediaKey])], lastActivity: now() };
            state.kidsEpisodeSessions = active;
            await queueUserStateWrite(state);
        });
        validate(snapshot || await readUserState(), profileId, deviceId, mediaKey);
    }

    function validate(state, profileId, deviceId, mediaKey) {
        const profile = state.profiles.find(item => item.id === profileId);
        if (profile?.kind !== "kids") return;
        const policy = normalizeKidsPolicy(profile.kidsPolicy, profile.pinHash);
        const current = now(), day = dayFormat.format(current);
        const usage = state.kidsUsage?.[profileId]?.date === day ? state.kidsUsage[profileId] : null;
        if (Number(usage?.extendedUntil || 0) > current) return;
        if (policy.hours) {
            const time = timeFormat.format(current);
            const [start, stop] = policy.hours.split("-");
            if (start < stop ? !(time >= start && time < stop) : !(time >= start || time < stop))
                throw limit("As aventuras voltam no próximo horário. Um responsável pode liberar mais tempo.");
        }
        const used = (usage?.intervals || []).reduce((sum, [start, end]) => sum + end - start, 0);
        if (policy.minutesPerDay && used >= policy.minutesPerDay * 60_000)
            throw limit("O tempo de hoje terminou. Um responsável pode liberar mais tempo.");
        if (!policy.maxEpisodes || !mediaKey.startsWith("episode:")) return;
        const saved = state.kidsEpisodeSessions?.[profileId + ":" + deviceId];
        const session = saved && current - saved.lastActivity <= sessionWindow ? saved : { episodes: [], lastActivity: 0 };
        if (!session.episodes.includes(mediaKey) && session.episodes.length >= policy.maxEpisodes)
            throw limit("Você chegou ao limite de episódios desta sessão. Um responsável pode liberar mais tempo.");
        return session;
    }

    async function record(profileId, deviceId, { id, events }) {
        const key = `${profileId}:${deviceId}:${id}`;
        const result = playingIntervals(watches.get(key), events, now());
        if (watches.size >= 200 && !watches.has(key)) watches.delete(watches.keys().next().value);
        if (result.sample) watches.set(key, result.sample);
        if (!result.intervals.length) return;
        return transaction(async () => {
            const state = await readUserState();
            const profile = state.profiles.find(item => item.id === profileId);
            if (profile?.kind !== "kids" || !normalizeKidsPolicy(profile.kidsPolicy).minutesPerDay) return;
            const day = dayFormat.format(now());
            const previous = state.kidsUsage?.[profileId];
            const usage = previous?.date === day ? previous : { date: day, intervals: [] };
            const today = result.intervals.filter(([, end]) => dayFormat.format(end) === day);
            usage.intervals = unionIntervals([...usage.intervals, ...today]);
            state.kidsUsage = { ...state.kidsUsage, [profileId]: usage };
            await queueUserStateWrite(state);
        });
    }

    async function extend(profileId, minutes) {
        return transaction(async () => {
            const state = await readUserState();
            const day = dayFormat.format(now());
            const previous = state.kidsUsage?.[profileId];
            const usage = previous?.date === day ? previous : { date: day, intervals: [] };
            usage.extendedUntil = now() + minutes * 60_000;
            state.kidsUsage = { ...state.kidsUsage, [profileId]: usage };
            await queueUserStateWrite(state);
            return { extendedUntil: new Date(usage.extendedUntil).toISOString() };
        });
    }
    return { check, record, extend };
}

function limit(message) {
    return new AppError(message, { status: 403, code: "PARENTAL_LIMIT" });
}
