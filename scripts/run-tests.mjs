import { spawn } from "node:child_process";
const suites = ["test-env-setup.mjs", "test-provider-recovery.mjs", "test-network-tv.mjs", "test-network-diagnostics.mjs", "test-android-tv-api.mjs", "test-android-tv-contract.mjs", "test-tv-collections.mjs", "test-tv-movie-catalog.mjs", "test-http-range.mjs", "test-tv-library-cache.mjs", "test-android-tv-release.mjs", "test-android-tv-update-api.mjs", "test-tv-focus.mjs", "test-automatic-launcher.mjs", "test-browser-ui-regressions.mjs", "test-network-launchers.mjs", "test-android-tv-ui-regressions.mjs", "test-library-watcher.mjs", "test-sync-coordinator.mjs", "test-profiles.mjs", "test-kids-authorization.mjs", "test-kids-discovery.mjs", "test-kids-api.mjs", "test-migrations.mjs", "test-local-security.mjs", "test-library-health.mjs", "test-media-compatibility.mjs", "test-adaptive-streaming.mjs", "test-media-cache.mjs", "test-profiles-collections.mjs", "test-admin-auth.mjs", "test-admin-api.mjs", "test-admin-library.mjs", "test-admin-profiles.mjs", "test-admin-logs.mjs"];
suites.splice(suites.indexOf("test-profiles.mjs") + 1, 0, "test-tv-personalization.mjs");
suites.splice(suites.indexOf("test-adaptive-streaming.mjs"), 0, "test-media-tools.mjs", "test-media-state.mjs", "test-media-priority.mjs", "test-hls-playlist-recovery.mjs", "test-recently-added.mjs");
suites.splice(suites.indexOf("test-media-compatibility.mjs") + 1, 0, "test-media-integrity.mjs");
suites.push("test-playback-marker-editing.mjs", "test-remux-seek.mjs");
let passed = 0;
suites.push("test-hls-session-lifecycle.mjs");
suites.push("test-library-scan.mjs");
suites.push("test-new-episode-scan.mjs", "test-episode-thumbnail.mjs");
suites.push("test-playback-diagnostics.mjs");
suites.push("test-user-state-concurrency.mjs");
suites.push("test-profile-api-concurrency.mjs");
suites.push("test-tv-playback-extras.mjs");
for (const suite of suites) { const code = await run(suite); if (code !== 0) { console.error(`\nFALHOU: ${suite}`); process.exitCode = 1; } else passed++; }
console.log(`\nResumo: ${passed}/${suites.length} suítes aprovadas.`);
function run(suite) { return new Promise((resolve) => { console.log(`\n→ ${suite}`); const child = spawn(process.execPath, [`scripts/${suite}`], { stdio: "inherit", windowsHide: true }); child.on("error", () => resolve(1)); child.on("close", resolve); }); }
