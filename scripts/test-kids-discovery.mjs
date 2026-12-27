import assert from "node:assert/strict";
import { arrangeKidsRows, kidsGroups, matchKidsGroup } from "../server/kids-discovery.mjs";
import { createKidsUsage, playingIntervals, unionIntervals } from "../server/kids-usage.mjs";

const movie = { id: "1", mediaKey: "movie:1", title: "Órbita", type: "movie", genres: ["Animação"], durationMinutes: 15 };
const groups = kidsGroups({ movies: [movie], series: [], collections: [] }, [
    { id: "orbita", kind: "character", name: "Órbita", mediaKeys: ["movie:1"] },
    { id: "empty", kind: "character", name: "Oculto", mediaKeys: ["movie:2"] },
    { id: "disabled", kind: "character", name: "Inativo", mediaKeys: ["movie:1"], active: false }
]);
assert.ok(groups.some(group => group.id === "orbita" && matchKidsGroup(group, "orbita")));
assert.ok(groups.some(group => group.id === "curtas"));
assert.ok(groups.some(group => group.id === "desenhos"));
assert.ok(!groups.some(group => ["empty", "disabled"].includes(group.id)));
assert.deepEqual(arrangeKidsRows([], []), []);
assert.equal(arrangeKidsRows([], groups)[0].type, "character");

const e = (kind, sequence, elapsedMs, positionMs) => ({ kind, sequence, elapsedMs, positionMs });
const report = playingIntervals(null, [
    e("first_frame", 1, 2000, 0), e("sample", 2, 5000, 3000), e("pause", 3, 5100, 3100),
    e("resume", 4, 10000, 3100), e("buffer_start", 5, 11000, 3500),
    e("buffer_end", 6, 14000, 3500), e("sample", 7, 20000, 9500),
    e("seek", 8, 20001, 60000), e("sample", 9, 22000, 62000)
], 22000);
assert.deepEqual(unionIntervals(report.intervals), [[2000, 5100], [10600, 11000], [14000, 20000]]);
assert.deepEqual(unionIntervals([[1000, 3000], [2000, 4000], [5000, 6000]]), [[1000, 4000], [5000, 6000]]);
assert.deepEqual(playingIntervals(report.sample, [e("sample", 9, 22000, 62000)], 23000).intervals, []);
let usageState = { profiles: [{ id: "alex", kind: "kids", kidsPolicy: { maxEpisodes: 1 } }] };
let time = Date.parse("2026-12-27T13:00:00Z");
const options = {
    readUserState: async () => structuredClone(usageState),
    queueUserStateWrite: async value => { usageState = value; },
    transaction: task => task(),
    now: () => time
};
const usage = createKidsUsage(options);
await usage.check("alex", "tv", "episode:1");
await usage.check("alex", "tv", "episode:2");
assert.equal(usageState.kidsEpisodeSessions, undefined);
await usage.check("alex", "tv", "episode:1", true);
await usage.check("alex", "tv", "episode:1", true);
assert.deepEqual(usageState.kidsEpisodeSessions["alex:tv"].episodes, ["episode:1"]);
await assert.rejects(createKidsUsage(options).check("alex", "tv", "episode:2"), { code: "PARENTAL_LIMIT" });
time += 90 * 60_000 + 1;
await createKidsUsage(options).check("alex", "tv", "episode:2", true);
assert.deepEqual(usageState.kidsEpisodeSessions["alex:tv"].episodes, ["episode:2"]);
console.log("Kids: grupos autorizados, seções vazias e tempo efetivo sem sobreposição.");
