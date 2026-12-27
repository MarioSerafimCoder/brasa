import assert from "node:assert/strict";
import { authorizeEpisode, authorizeSeries } from "../server/content-authorization.mjs";
import { contentDecision, parseContentRating } from "../js/utils/content-policy.js";
import { createProfileSessions } from "../server/profile-sessions.mjs";
import { hashPin } from "../server/profile-contract.mjs";

for (const [label, age] of [["Livre", 0], ["BR: 6 anos", 6], ["10+", 10], ["12 anos", 12], ["14", 14], ["16", 16], ["18", 18], ["US: TV-Y7", 10], ["PG-13", 14], ["UK: 12A", null], ["Não classificado", null]]) {
    assert.equal(parseContentRating(label).age, age, label);
}
const kid = { id: "kids", kind: "kids", maxContentRating: 10, kidsPolicy: { exitProtected: true, decisions: {} } };
const movie = { id: "a", video: "a.mkv", audience: "kids" };
assert.equal(contentDecision({ ...movie, contentRating: "16" }, kid).reason, "age-limit");
assert.equal(contentDecision(movie, kid).reason, "unrated");
kid.kidsPolicy.decisions["movie:a"] = "approved";
assert.ok(contentDecision(movie, kid).allowed);
assert.ok(!contentDecision({ ...movie, contentRating: "16" }, kid).allowed);
kid.kidsPolicy.decisions["movie:a"] = "exception";
assert.ok(contentDecision({ ...movie, contentRating: "16" }, kid).allowed);
assert.ok(!contentDecision({ ...movie, audience: "adult" }, kid).allowed);
const episode = { id: "e", video: "e.mkv" };
const series = { id: "s", contentRating: "Livre", seasons: [{ episodes: [episode] }] };
assert.ok(authorizeSeries(series, kid).allowed);
assert.ok(authorizeEpisode(episode, series, series.seasons[0], kid).allowed);
assert.ok(!authorizeEpisode({ ...episode, contentRating: "14" }, series, series.seasons[0], kid).allowed);
assert.ok(!authorizeEpisode(episode, series, { contentRating: "14" }, kid).allowed);
kid.kidsPolicy.decisions["series:s"] = "blocked";
assert.ok(!authorizeEpisode(episode, series, series.seasons[0], kid).allowed);

const adult = { id: "adult", kind: "adult", pinHash: hashPin("4137") };
let state = { profiles: [kid, adult], parental: { pinHash: hashPin("7291") } };
let clock = 0;
const options = { readUserState: async () => state, queueUserStateWrite: async value => { state = value; }, transaction: task => task(), now: () => clock };
const device = { id: "test-device-1001", allowedProfileIds: [] };
const other = { id: "test-device-1002", allowedProfileIds: [] };
const sessions = createProfileSessions(options);
assert.equal((await sessions.select(device, { profileId: kid.id })).valid, true);
assert.equal((await sessions.select(device, { profileId: adult.id })).challenge, "parental");
assert.equal((await sessions.select(device, { profileId: adult.id, parentalPin: "7291" })).challenge, "profile");
await assert.rejects(sessions.requireProfile(device, adult.id), { status: 403 });
for (let i = 0; i < 5; i++) await assert.rejects(
    sessions.select(device, { profileId: adult.id, parentalPin: "1111", pin: "4137" }), { status: 403 });
await assert.rejects(sessions.select(device, { profileId: adult.id, parentalPin: "7291", pin: "4137" }), { status: 429 });
clock += 60_001;
assert.ok((await sessions.select(device, { profileId: adult.id, parentalPin: "7291", pin: "4137" })).valid);
const authorized = await sessions.requireProfile(device, adult.id);
sessions.grantPlayback(device, authorized, "stream");
assert.equal(await sessions.requirePlayback(device, "stream"), adult.id);
await assert.rejects(sessions.requirePlayback(other, "stream"), { status: 403 });
await sessions.select(device, { profileId: kid.id });
await assert.rejects(sessions.requirePlayback(device, "stream"), { status: 403 });
kid.maxContentRating = 6;
await assert.rejects(sessions.requireProfile(device, kid.id), { status: 403 });
const restarted = createProfileSessions(options);
assert.equal((await restarted.select(device, { profileId: adult.id })).challenge, "parental");
assert.equal((await restarted.select(device, { profileId: kid.id })).valid, true);
await restarted.select(device, { profileId: adult.id, parentalPin: "7291", pin: "4137" });
await assert.rejects(createProfileSessions(options).requireProfile(device, adult.id),
    { code: "PROFILE_SESSION_REQUIRED", status: 403 });
const free = { id: "free", kind: "adult" };
state.profiles.push(free);
await restarted.select(device, { profileId: free.id });
assert.equal((await createProfileSessions(options).requireProfile(device, free.id)).profileId, free.id);
await assert.rejects(createProfileSessions(options).requireProfile({ ...device, allowedProfileIds: [kid.id] }, free.id), { status: 403 });
console.log("BRasa Kids: classificações, decisões, PIN, sessões e concessões HLS verificadas.");
