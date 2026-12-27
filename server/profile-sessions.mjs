import { AppError, ForbiddenError, ValidationError } from "./app-errors.mjs";
import { hashPin, normalizeKidsPolicy, publicProfile, verifyPinHash } from "./profile-contract.mjs";

export function createProfileSessions({ readUserState, queueUserStateWrite, transaction, now = Date.now }) {
    const sessions = new Map();
    const attempts = new Map();
    const grants = new Map();

    function allowed(device, profile) {
        if (!profile || (device.allowedProfileIds.length && !device.allowedProfileIds.includes(profile.id))) return false;
        const devices = profile.kind === "kids" ? normalizeKidsPolicy(profile.kidsPolicy).deviceIds : [];
        return !devices.length || devices.includes(device.id);
    }

    function exitHash(state, profile) {
        if (profile?.kind !== "kids" || !normalizeKidsPolicy(profile.kidsPolicy, profile.pinHash).exitProtected) return "";
        return state.parental?.pinHash || profile.pinHash || "";
    }

    function challenge(state, device, target) {
        const previousId = state.profileSelections?.[device.id]?.profileId;
        const current = state.profiles.find(item => item.id === previousId);
        const parentalHash = current?.id !== target.id ? exitHash(state, current) : "";
        const adultHash = target.kind === "adult" ? target.pinHash || "" : "";
        return { parentalHash, adultHash };
    }

    function fingerprint(state, device, profile) {
        return JSON.stringify([device.allowedProfileIds, profile.kind, profile.pinHash, state.parental?.pinHash,
            profile.maxContentRating, profile.kidsPolicy]);
    }

    async function status(device) {
        const state = await readUserState();
        const activeId = state.profileSelections?.[device.id]?.profileId || "";
        const profile = state.profiles.find(item => item.id === activeId);
        return {
            activeProfileId: allowed(device, profile) ? activeId : "",
            exitProtected: Boolean(exitHash(state, profile)),
            resume: allowed(device, profile) && profile.kind === "kids" &&
                Boolean(normalizeKidsPolicy(profile.kidsPolicy).resumeOnStartup)
        };
    }

    async function select(device, input, { legacy = false, resume = false } = {}) {
        return transaction(async () => {
            const state = await readUserState();
            const profile = state.profiles.find(item => item.id === input?.profileId);
            if (!allowed(device, profile)) throw new ForbiddenError("Perfil não autorizado neste dispositivo.");
            if (resume && state.profileSelections?.[device.id]?.profileId !== profile.id)
                return { valid: false, challenge: "selection" };
            const { parentalHash, adultHash } = challenge(state, device, profile);
            if (parentalHash && !input.parentalPin) return { valid: false, challenge: "parental" };
            if (adultHash && !input.pin) return { valid: false, challenge: "profile" };
            if (parentalHash) checkPin("parental", parentalHash, input.parentalPin);
            if (adultHash) checkPin(`profile:${profile.id}`, adultHash, input.pin);
            const previous = state.profileSelections?.[device.id];
            if (previous?.profileId !== profile.id || (!legacy && !previous?.explicit)) {
                state.profileSelections = { ...state.profileSelections, [device.id]: { profileId: profile.id, explicit: !legacy } };
                await queueUserStateWrite(state);
            }
            const old = sessions.get(device.id);
            const revision = fingerprint(state, device, profile);
            if (old?.profileId !== profile.id || old?.fingerprint !== revision) {
                forget(device.id);
                sessions.set(device.id, { profileId: profile.id, fingerprint: revision, legacy, streams: new Set() });
            }
            return { valid: true, profile: publicProfile(profile) };
        });
    }

    function checkPin(key, pinHash, pin) {
        const current = attempts.get(key) || { count: 0, blockedUntil: 0 };
        if (current.blockedUntil > now()) throw new AppError("Muitas tentativas. Tente novamente em um minuto.", { status: 429, code: "PIN_LOCKED" });
        if (current.blockedUntil) current.count = 0;
        if (verifyPinHash({ pinHash }, pin)) {
            attempts.delete(key);
            return;
        }
        current.count++;
        if (current.count >= 5) current.blockedUntil = now() + 60_000;
        attempts.set(key, current);
        throw new ForbiddenError("Código incorreto.");
    }

    async function requireProfile(device, profileId) {
        const state = await readUserState();
        const profile = state.profiles.find(item => item.id === profileId);
        if (!allowed(device, profile)) throw new ForbiddenError("Perfil não autorizado neste dispositivo.");
        const persisted = state.profileSelections?.[device.id];
        const session = sessions.get(device.id);
        if (session?.profileId === profileId && session.fingerprint === fingerprint(state, device, profile)) return session;
        if (!persisted?.explicit && !session?.profileId && (persisted?.profileId === profileId || !persisted)) {
            const result = await select(device, { profileId }, { legacy: true });
            if (result.valid) return sessions.get(device.id);
        }
        if (!persisted?.explicit && session?.legacy) {
            const result = await select(device, { profileId }, { legacy: true });
            if (result.valid) return sessions.get(device.id);
        }
        if (!session && persisted?.explicit && persisted.profileId === profileId) {
            const result = await select(device, { profileId }, { resume: true });
            if (result.valid) return sessions.get(device.id);
        }
        throw new AppError("Selecione e autorize o perfil na tela de perfis.", { status: 403, code: "PROFILE_SESSION_REQUIRED" });
    }

    function grantPlayback(device, session, streamId) {
        if (sessions.get(device.id) !== session) throw new ForbiddenError("O perfil foi alterado.");
        const streams = grants.get(device.id) || new Map();
        if (streams.size >= 32) streams.delete(streams.keys().next().value);
        streams.set(streamId, session);
        grants.set(device.id, streams);
    }

    async function requirePlayback(device, streamId) {
        const grant = grants.get(device.id)?.get(streamId);
        if (!grant) throw new ForbiddenError("Reprodução não autorizada para este dispositivo.");
        const current = await requireProfile(device, grant.profileId);
        if (current !== grant) throw new ForbiddenError("A autorização de reprodução foi alterada.");
        return current.profileId;
    }

    function forget(deviceId) {
        for (const close of sessions.get(deviceId)?.streams || []) close();
        sessions.delete(deviceId);
        grants.delete(deviceId);
    }

    function watchStream(device, session, response) {
        if (sessions.get(device.id) !== session) throw new ForbiddenError("O perfil foi alterado.");
        const close = () => response.destroy();
        session.streams.add(close);
        response.once("close", () => session.streams.delete(close));
    }

    async function setSharedCode(input) {
        if (!/^\d{4}$/.test(String(input || ""))) throw new ValidationError("Informe um código de quatro dígitos.");
        return transaction(async () => {
            const state = await readUserState();
            state.parental = { ...state.parental, pinHash: hashPin(input) };
            await queueUserStateWrite(state);
            for (const deviceId of [...sessions.keys()]) forget(deviceId);
            attempts.delete("parental");
            return { configured: true };
        });
    }

    return { allowed, select, status, requireProfile, grantPlayback, requirePlayback, watchStream, forget, setSharedCode };
}
