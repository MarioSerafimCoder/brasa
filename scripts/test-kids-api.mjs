import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hashPin } from "../server/profile-contract.mjs";
import { createDeviceStore } from "../server/device-store.mjs";

// Real HTTP routes, disposable library: never touch the user's profiles or credentials.
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = await fs.mkdtemp(path.join(os.tmpdir(), "brasa-kids-api-"));
const captures = process.env.BRASA_KIDS_CAPTURE_DIR;
let child, stopped, output = "";
try {
    await Promise.all(["scripts", "server", "js"].map(folder => fs.cp(path.join(source, folder), path.join(root, folder), { recursive: true })));
    if (captures) {
        for (const folder of ["admin", "tv", "components", "pages", "css", "Logo", "assets/kids"]) {
            await fs.cp(path.join(source, folder), path.join(root, folder), { recursive: true });
        }
        await fs.copyFile(path.join(source, "index.html"), path.join(root, "index.html"));
    }
    await fs.writeFile(path.join(root, "package.json"), '{"type":"module"}');
    await fs.mkdir(path.join(root, "data"));
    const movies = [
        { id: "1", title: "Viagem à Lua", audience: "kids", contentRating: "BR:6", video: "assets/movies/a.mp4", poster:"assets/kids/avatars/05.svg", genres: ["Aventura"] },
        { id: "2", title: "Conteúdo restrito", audience: "kids", contentRating: "16", video: "assets/movies/b.mp4" },
        { id: "3", title: "Sem classificação", audience: "kids", video: "assets/movies/c.mp4" }
    ];
    const episodes = [
        { id: "ep1", title: "Piloto", seasonNumber: 1, episodeNumber: 1, video: "assets/series/a.mp4" },
        { id: "ep2", title: "Final adulto", seasonNumber: 1, episodeNumber: 2, contentRating: "16", video: "assets/series/b.mp4" },
        { id: "ep3", title: "Nova temporada", seasonNumber: 2, episodeNumber: 1, video: "assets/series/c.mp4" }
    ];
    await fs.writeFile(path.join(root, "data/movies.js"), `export const getMovies=()=>${JSON.stringify(movies)}`);
    await fs.writeFile(path.join(root, "data/series.js"), `export const getSeries=()=>${JSON.stringify([{ id:"luas",title:"Luas",contentRating:"Livre",seasons:[{seasonNumber:1,episodes:episodes.slice(0,2)},{seasonNumber:2,episodes:episodes.slice(2)}] }])}`);
    await fs.writeFile(path.join(root, "data/collections.js"), 'export const collections = [];');
    for (const item of [...movies, ...episodes]) {
        const filename = path.join(root, item.video);
        await fs.mkdir(path.dirname(filename), { recursive: true });
        await fs.writeFile(filename, Buffer.alloc(512, 65));
    }
    if (process.env.BRASA_KIDS_TEST_FFMPEG) {
        execFileSync(process.env.BRASA_KIDS_TEST_FFMPEG, ["-y","-v","error","-f","lavfi","-i","color=c=0x283a80:s=320x180:r=24",
            "-t","8","-c:v","libx264","-pix_fmt","yuv420p",path.join(root,"assets/movies/a.mp4")]);
    }
    const initial = {
        version: 1,
        parental: { pinHash: hashPin("4297"), groups: [
            { id:"lua", name:"Universo Lua", kind:"character", mediaKeys:["movie:1","movie:2","series:luas"] },
            { id:"bloqueado", name:"Grupo bloqueado", kind:"character", mediaKeys:["movie:2"] }
        ] },
        profiles: [
            { id:"kids",name:"Alex",kind:"kids",avatar:{type:"illustrated",value:"05"},maxContentRating:6,kidsPolicy:{ exitProtected:true, resumeOnStartup:true, decisions:{"movie:3":"approved"} } },
            { id:"adult",name:"Responsável",kind:"adult",pinHash:hashPin("7182") }
        ],
        states:{ kids:{ favorites:["movie:1","movie:2"], progress:{"movie:2":{currentTime:50}} }, adult:{} }
    };
    await fs.writeFile(path.join(root,"data/user-state.json"), JSON.stringify(initial));
    const device = await createDeviceStore(root).create({ name:"TV de teste" });
    const reserve = net.createServer(); reserve.listen(0, "127.0.0.1"); await once(reserve, "listening");
    const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
    child = spawn(process.execPath, [path.join(root, "scripts/brasa-server.mjs")], { cwd: root, windowsHide: true,
        env: { ...process.env, BRASA_PORT: String(port), BRASA_HOST: "127.0.0.1", BRASA_SKIP_STARTUP_SYNC: "1", BRASA_WATCH_LIBRARY: "0", BRASA_DAILY_RECOVERY: "0", ...(process.env.BRASA_KIDS_TEST_FFMPEG && { FFMPEG_PATH: process.env.BRASA_KIDS_TEST_FFMPEG, FFPROBE_PATH: process.env.BRASA_KIDS_TEST_FFPROBE }) }, stdio: ["ignore", "pipe", "pipe"] });
    stopped = once(child, "exit");
    child.stdout.on("data", data => output += data); child.stderr.on("data", data => output += data);
    let state;
    for (let attempt = 0; attempt < 100; attempt++) {
        if (child.exitCode !== null) throw new Error(output);
        state = await fs.readFile(path.join(root, ".brasa-server.json"), "utf8").then(JSON.parse).catch(() => null);
        if (state) break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(state, output);
    const base = `http://127.0.0.1:${state.port}`;
    const tvHeaders = { "x-brasa-device-token": device.token };
    const tv = (url, headers = {}) => fetch(base + url, { headers: { ...tvHeaders, ...headers } });
    async function select(profileId, codes = {}) {
        const response = await fetch(base + "/api/v1/tv/profile-session", { method:"POST",
            headers:{ ...tvHeaders, "Content-Type":"application/json" }, body:JSON.stringify({ profileId, ...codes }) });
        return { status: response.status, body: await response.json() };
    }
    assert.equal((await select("adult")).body.data.challenge, "profile");
    assert.equal((await select("kids")).body.data.valid, true);
    const kids = await tv("/api/tv/catalog?profileId=kids").then(response => response.json());
    assert.deepEqual(kids.data.movies.map(item => item.id), ["1","3"]);
    assert.deepEqual(kids.data.favorites, ["movie:1"]);
    assert.deepEqual(kids.data.progress, {});
    assert.equal(kids.data.series[0].seasons[0].episodes.length, 1);
    const compact = (await tv("/api/v1/tv/home?profileId=kids&compact=1").then(response => response.json())).data;
    const card = compact.rows.find(row => row.id === "series").items[0];
    assert.equal(card.summary, true);
    assert.equal(card.seasons[0].episodes[0].mediaKey, "episode:ep1");
    const details = (await tv("/api/v1/tv/details/series%3Aluas?profileId=kids").then(response => response.json())).data;
    assert.equal(details.seasons[0].episodes.length, 1);
    assert.equal(details.seasons[1].episodes.length, 1);
    const paged = (await tv("/api/v1/tv/details/series%3Aluas?profileId=kids&paged=1").then(response => response.json())).data;
    assert.equal(paged.seasons[0].episodesLoaded, true);
    assert.equal(paged.seasons[1].episodesLoaded, false);
    assert.equal(paged.seasons[1].episodeCount, 1);
    assert.deepEqual(paged.seasons[1].episodes, []);
    const season = (await tv("/api/v1/tv/details/series%3Aluas?profileId=kids&paged=1&season=2").then(response => response.json())).data;
    assert.equal(season.seasons[0].episodesLoaded, false);
    assert.deepEqual(season.seasons[1].episodes.map(item => item.mediaKey), ["episode:ep3"]);
    assert.equal((await tv("/api/v1/tv/details/series%3Aluas?profileId=kids&paged=1&season=3")).status, 404);
    assert.equal((await tv("/api/v1/tv/details/series%3Aluas?profileId=adult")).status, 403);
    const row = (await tv("/api/v1/tv/home/rows/series?profileId=kids&offset=0").then(response => response.json())).data;
    assert.equal(row.items[0].mediaKey, "series:luas");
    assert.equal(row.nextOffset, null);
    const group = await tv("/api/v1/tv/kids/groups/lua?profileId=kids").then(response => response.json());
    assert.deepEqual(group.data.items.map(item => item.mediaKey), ["movie:1","series:luas"]);
    assert.equal((await tv("/api/v1/tv/kids/groups/bloqueado?profileId=kids")).status, 403);
    assert.equal((await tv("/api/tv/catalog?profileId=adult")).status, 403);
    assert.equal((await tv("/api/tv/stream/movie:2?profileId=kids")).status, 403);
    assert.equal((await tv("/api/v1/tv/playback/episode:ep2?profileId=kids")).status, 404);
    assert.equal((await tv("/api/v1/tv/thumbnail/episode:ep2?profileId=kids")).status, 403);
    assert.equal((await tv("/api/v1/tv/hls/0123456789abcdef01234567/seg-00001.ts")).status, 403);
    assert.equal((await tv("/api/tv/stream/movie:1?profileId=kids", { range:"bytes=0-31" })).status, 206);
    let grantedPlaylist = "", grantedSegment = "";
    if (process.env.BRASA_KIDS_TEST_FFMPEG) {
        const path = "/api/v1/tv/playback/movie:1?profileId=kids&fallback=transcode";
        for (let i = 0; i < 80 && !grantedPlaylist; i++) {
            const response = await tv(path);
            const { data } = await response.json();
            assert.equal(response.status, 200);
            assert.notEqual(data.preparationStatus, "failed", data.errorMessage);
            grantedPlaylist = data.playbackUrl;
            if (!grantedPlaylist) await new Promise(resolve => setTimeout(resolve,250));
        }
        assert.ok(grantedPlaylist, "O FFmpeg não disponibilizou a playlist.");
        const manifest = await tv(grantedPlaylist);
        assert.equal(manifest.status, 200);
        const master = await manifest.text();
        assert.match(master, /#EXTM3U/);
        const firstUri = text => text.split(/\r?\n/).find(line => line && !line.startsWith("#"));
        const variant = new URL(firstUri(master), base + grantedPlaylist).pathname;
        const media = await tv(variant);
        assert.equal(media.status, 200);
        grantedSegment = new URL(firstUri(await media.text()), base + variant).pathname;
        const segment = await tv(grantedSegment, { range: "bytes=0-31" });
        assert.equal(segment.status, 206);
        assert.equal((await segment.arrayBuffer()).byteLength, 32);
    }
    assert.equal((await select("adult")).body.data.challenge, "parental");
    assert.equal((await select("adult", { parentalPin:"4297",pin:"7182" })).body.data.valid, true);
    if (grantedPlaylist) assert.equal((await tv(grantedPlaylist)).status, 403);
    if (grantedSegment) assert.equal((await tv(grantedSegment)).status, 403);
    assert.equal((await tv("/api/tv/catalog?profileId=kids")).status, 403);
    assert.equal((await tv("/api/tv/stream/movie:2?profileId=adult", { range:"bytes=0-31" })).status, 206);
    const opened = await fetch(base+"/api/web/profile-session");
    const cookie = opened.headers.get("set-cookie").split(";")[0];
    const webHeaders = { cookie, "Content-Type":"application/json", "x-brasa-request":"1" };
    const webSelect = await fetch(base+"/api/web/profile-session", { method:"POST", headers:webHeaders, body:'{"profileId":"kids"}' });
    assert.equal((await webSelect.json()).valid, true);
    assert.deepEqual((await fetch(base+"/api/web/catalog", {headers:webHeaders}).then(response=>response.json())).movies.map(item=>item.id), ["1","3"]);
    assert.equal((await fetch(base+"/assets/movies/b.mp4", {headers:webHeaders})).status, 403);
    assert.equal((await fetch(base+"/data/movies.js", {headers:webHeaders})).status, 403);
    assert.equal((await fetch(base+"/api/profiles/adult/state", {headers:webHeaders})).status, 403);
    assert.equal((await fetch(base+"/api/admin/parental", {headers:webHeaders})).status, 401);
    if (captures) {
        const { chromium } = await import(pathToFileURL(process.env.BRASA_PLAYWRIGHT_MODULE).href);
        const browser = await chromium.launch({ headless:true });
        await fs.mkdir(captures,{recursive:true});
        try {
            const page = await browser.newPage({ viewport:{width:1280,height:800} });
            await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
            await page.goto(base);
            await page.getByRole("button",{name:/Alex/}).click();
            await page.getByText("Oi, Alex!",{exact:true}).waitFor();
            await page.screenshot({path:path.join(captures,"kids-web.png"),animations:"disabled"});
            const tvPage = await browser.newPage({ viewport:{width:1280,height:720} });
            await tvPage.addInitScript(token => localStorage.setItem("brasa:tv-device-token",token), device.token);
            await tvPage.goto(base+"/tv/");
            await tvPage.getByRole("button",{name:/Alex/}).click();
            await tvPage.getByText("Oi, Alex",{exact:true}).waitFor();
            await tvPage.getByRole("button",{name:/Universo Lua/}).focus();
            await tvPage.keyboard.press("Enter");
            await tvPage.getByRole("heading",{name:"Universo Lua"}).waitFor();
            await tvPage.screenshot({path:path.join(captures,"kids-tv-web-grupo.png")});
            const adminPage = await browser.newPage({ viewport:{width:1280,height:900} });
            await adminPage.goto(base+"/admin/#parental");
            await adminPage.getByLabel("Senha",{exact:true}).fill("FixtureKids4219");
            await adminPage.getByLabel("Confirmar senha").fill("FixtureKids4219");
            await adminPage.getByRole("button",{name:"Criar acesso"}).click();
            await adminPage.getByRole("heading",{name:"Catálogo do perfil"}).waitFor();
            await adminPage.getByText("Acima da classificação do perfil",{exact:false}).first().waitFor();
            await adminPage.screenshot({path:path.join(captures,"kids-controle-parental.png"),fullPage:true});
        } finally { await browser.close(); }
    }
    console.log("HTTP Kids: seleção, PINs, busca, coleções, histórico, Range, HLS e isolamento no navegador.");
} finally {
    if (child && child.exitCode === null) { child.kill(); await stopped; }
    const checked = path.resolve(root);
    if (path.dirname(checked) !== path.resolve(os.tmpdir()) || !path.basename(checked).startsWith("brasa-kids-api-")) throw new Error("Unsafe temporary directory");
    await fs.rm(checked, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
