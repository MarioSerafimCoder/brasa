import assert from "node:assert/strict";
import { createDeviceController } from "../server/device-controller.mjs";
import { isServiceDiscoveryQuery, startServiceDiscovery } from "../server/service-discovery.mjs";

let payload;
const sent = [];
const send = (_response, status, body) => sent.push({ status, body });
const services = {
    checkUsage: async () => {},
    profiles: async () => [{ id: "adult", name: "Adulto" }],
    catalog: async () => ({ movies: [] }),
    home: async () => ({ profile: { id: "adult" }, rows: [{ id: "movies", title: "Filmes", items: [] }] }),
    search: async (_device, _profile, query) => [{ mediaKey: "movie:42", title: query }],
    playback: async (_device, _profile, key, capabilities, fallback, prepare, positionMs) => ({ mediaKey: key, playbackUrl: `/api/tv/stream/${key}`, capabilities, fallback, prepare, positionMs }),
    progress: async () => null, saveProgress: async () => ({}), saveFavorite: async () => ({ favorite: true }), saveSignal: async (_profile, key, action, enabled) => ({ key, action, enabled }), savePreferences: async (_profile, value) => value, resetPersonalization: async () => ({ reset: true }), verifyPin: async () => true, stream: async () => {}
};
const controller = createDeviceController({
    profileSessions: { requireProfile: async (_device, profileId) => ({ profileId }) },
    pairing: { start: async () => ({}), status: () => ({}), list: () => [], approve: async () => ({}), reject: () => ({}) },
    auth: { requireDevice: async () => ({ id: "tv", allowedProfileIds: ["adult"] }), requireProfile: (_device, id) => id },
    settingsStore: { load: async () => ({ lanAccessEnabled: true, serverName: "BRasa Sala" }), save: async (value) => value },
    deviceStore: { list: async () => [], update: async () => ({}), revoke: async () => ({}), remove: async () => ({}) },
    networkInfo: () => [],
    networkInspector: { inspect: async () => ({ available: true, type: "ethernet", ip: "192.168.1.10" }), firewall: async () => ({ configured: true }) },
    networkDiagnostics: { start: () => ({ id: "network-test-1", state: "ready" }), status: () => ({ id: "network-test-1", state: "running" }), cancel: () => ({ id: "network-test-1", state: "cancelled" }) },
    tvServices: services, readBody: async () => payload || {}, send
});
const request = { method: "GET", headers: {}, socket: { remoteAddress: "192.168.1.25" } };
const response = { setHeader() {} };

await controller.handle(request, response, new URL("http://brasa/api/v1/bootstrap"));
assert.equal(sent.pop().body.data.apiVersion, 1);
await controller.handle(request, response, new URL("http://brasa/api/v1/network/status"));
assert.equal(sent.pop().body.data.server.type, "ethernet");
request.method = "POST";payload = { profile: "1080p" };await controller.handle(request, response, new URL("http://brasa/api/v1/network/test"));assert.equal(sent.pop().status, 201);
request.method = "GET";await controller.handle(request, response, new URL("http://brasa/api/v1/network/test/network-test-1"));assert.equal(sent.pop().body.data.state, "running");
request.method = "POST";await controller.handle(request, response, new URL("http://brasa/api/v1/network/test/network-test-1/cancel"));assert.equal(sent.pop().body.data.state, "cancelled");request.method = "GET";
await controller.handle(request, response, new URL("http://brasa/api/v1/tv/home?profileId=adult"));
assert.equal(sent.pop().body.data.rows[0].id, "movies");
await controller.handle(request, response, new URL("http://brasa/api/v1/tv/search?profileId=adult&q=Superman"));
assert.equal(sent.pop().body.data[0].title, "Superman");
request.method = "PUT"; await controller.handle(request, response, new URL("http://brasa/api/tv/profiles/adult/favorites/series:show")); assert.equal(sent.pop().body.data.favorite, true);
await controller.handle(request, response, new URL("http://brasa/api/v1/tv/profiles/adult/actions/like/movie:42")); assert.equal(sent.pop().body.data.action, "like"); request.method = "GET";
const videoCapabilities=[{codec:"hevc",maxWidth:3840,maxHeight:2160,maxBitrate:80000000,hardware:true,profiles:["main10"]}];
request.headers={"x-brasa-playback-containers":"matroska,mp4","x-brasa-video-codecs":"hevc,hevc-main10,dolby-vision","x-brasa-audio-codecs":"aac,eac3","x-brasa-hdr-types":"hdr10,dolby-vision","x-brasa-video-capabilities":JSON.stringify(videoCapabilities),"x-brasa-max-video-width":"3840","x-brasa-max-video-height":"2160"};
await controller.handle(request, response, new URL("http://brasa/api/v1/tv/playback/movie:42?profileId=adult&fallback=transcode&positionMs=1234567"));
const playbackResponse=sent.pop().body.data;assert.equal(playbackResponse.mediaKey,"movie:42");assert.equal(playbackResponse.fallback,"transcode");assert.equal(playbackResponse.positionMs,1234567);assert.deepEqual(playbackResponse.capabilities,{containers:["matroska","mp4"],videoCodecs:["hevc","hevc-main10","dolby-vision"],audioCodecs:["aac","eac3"],hdrTypes:["hdr10","dolby-vision"],videoCapabilities,maxWidth:3840,maxHeight:2160});

await controller.handle(request, response, new URL("http://brasa/api/v1/tv/playback/series:7?profileId=adult&prepare=0"));
const seriesPlayback=sent.pop().body.data;assert.equal(seriesPlayback.mediaKey,"series:7");assert.equal(seriesPlayback.prepare,false);

let published, stopped = false;
const discovery = await startServiceDiscovery({ enabled: true, name: "BRasa Sala", port: 4173, createPublisher: async () => ({
    async start(options) { published = options; }, async stop() { stopped = true; }
}) });
assert.equal(discovery.active, true);
assert.deepEqual(published.txt, { api: "1", pairing: "required" });assert.equal(published.type, "_brasa._tcp.local");
await discovery.stop();
assert.equal(stopped, true);
assert.equal((await startServiceDiscovery({ enabled: false })).active, false);
const dnsName = (value) => Buffer.concat([...value.split(".").map((label) => Buffer.concat([Buffer.from([Buffer.byteLength(label)]), Buffer.from(label)])), Buffer.from([0])]);
const query = (value, type = 12, flags = 0) => { const header = Buffer.alloc(12);header.writeUInt16BE(flags, 2);header.writeUInt16BE(1, 4);const tail = Buffer.alloc(4);tail.writeUInt16BE(type, 0);tail.writeUInt16BE(1, 2);return Buffer.concat([header, dnsName(value), tail]); };
assert.equal(isServiceDiscoveryQuery(query("_brasa._tcp.local")), true);
assert.equal(isServiceDiscoveryQuery(query("_brasa._tcp.local", 12, 0x8400)), false);
assert.equal(isServiceDiscoveryQuery(query("_outra._tcp.local")), false);
assert.equal(isServiceDiscoveryQuery(Buffer.from("_brasa")), false);
console.log("API Android TV: bootstrap, home, playback e descoberta aprovados.");
