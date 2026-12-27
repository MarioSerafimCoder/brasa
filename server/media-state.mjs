import fs from "node:fs/promises";
import path from "node:path";

export function createMediaStateStore(root) {
    const file = path.join(root, "data", "media-state.json");
    const backup = path.join(root, "data", "media-state.backup.json");
    let state = null;
    let queue = Promise.resolve();
    const defaults = () => ({
        version: 5,
        settings: {
            autoAnalyze: true,
            autoPrepare: false,
            generateThumbnails: true,
            extractSubtitles: true,
            keepOriginal: true,
            cpuFallback: true,
            maxConcurrent: 1,
            acceleration: "auto",
            quality: "balanced",
            audioLanguage: "pt-br",
            subtitleLanguages: ["pt-br", "en"],
            minimumFreeGb: 5,
            maxPreparedGb: 250,
            maxHlsGb: 160,
            removePartialOnFailure: true,
            retainAdvancedPreparation: true,
            hlsSegmentSeconds: 2,
            hlsStartBufferSeconds: 12,
            hlsTargetBufferSeconds: 30,
            hlsMaxBufferSeconds: 90,
            paused: false
        },
        items: {},
        updatedAt: ""
    });

    function serialize(work) {
        const next = queue.catch(() => {}).then(work);
        queue = next;
        return next;
    }

    async function readOptional(target) {
        try { return await fs.readFile(target, "utf8"); }
        catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }
    }

    async function replace(target, content) {
        const temporary = target + "." + process.pid + ".tmp";
        try {
            await fs.writeFile(temporary, content, "utf8");
            await fs.rename(temporary, target);
        } finally {
            await fs.rm(temporary, { force: true }).catch(() => {});
        }
    }

    async function commit(next, previous) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        if (previous !== null) await replace(backup, previous);
        const saved = { ...next, updatedAt: new Date().toISOString() };
        await replace(file, JSON.stringify(saved, null, 2) + "\n");
        state = saved;
        return saved;
    }

    async function read() {
        if (state) return state;
        const text = await readOptional(file);
        if (text === null) {
            const backupText = await readOptional(backup);
            return commit(backupText === null ? defaults() : migrate(JSON.parse(backupText)), null);
        }
        let parsed;
        try { parsed = JSON.parse(text); }
        catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            const backupText = await readOptional(backup);
            const recovered = backupText === null ? defaults() : migrate(JSON.parse(backupText));
            await fs.copyFile(file, file + ".corrupt-" + Date.now());
            return commit(recovered, null);
        }
        const migrated = migrate(parsed);
        if (parsed.version !== migrated.version) return commit(migrated, text);
        state = migrated;
        return state;
    }

    function migrate(parsed) {
        const base = defaults();
        const version = Number(parsed.version || 1);
        const settings = { ...base.settings, ...parsed.settings };
        if (version < 2) Object.assign(settings, { autoAnalyze: true, autoPrepare: true, cpuFallback: true, acceleration: "auto" });
        if (version < 3) Object.assign(settings, { hlsSegmentSeconds: 2, hlsTargetBufferSeconds: 30, hlsMaxBufferSeconds: 90 });
        if (version < 4) settings.autoPrepare = false;
        if (version < 5) settings.hlsStartBufferSeconds = 12;
        return { ...base, ...parsed, version: 5, settings };
    }

    function load() { return state ? Promise.resolve(state) : serialize(read); }
    function change(mutate) {
        return serialize(async () => {
            const current = await read();
            const previous = await readOptional(file);
            if (previous !== null) JSON.parse(previous);
            return commit(mutate(current), previous);
        });
    }

    return {
        load,
        save: () => change(current => current),
        get: async key => (await load()).items[key],
        all: load,
        update: async (key, patch) => {
            const next = await change(current => ({
                ...current,
                items: {
                    ...current.items,
                    [key]: { ...current.items[key], ...patch, updatedAt: new Date().toISOString() }
                }
            }));
            return next.items[key];
        },
        remove: key => change(current => {
            const items = { ...current.items };
            delete items[key];
            return { ...current, items };
        }),
        settings: async () => (await load()).settings,
        setSettings: async input => {
            const next = await change(current => ({ ...current, settings: { ...current.settings, ...input } }));
            return next.settings;
        }
    };
}
