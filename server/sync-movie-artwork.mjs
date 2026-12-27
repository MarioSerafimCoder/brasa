import fs from "node:fs/promises";
import path from "node:path";
import { slugify } from "./sync-normalization.mjs";

export function createMovieArtwork({
  rootDir,
  postersDir,
  backdropsDir,
  isDryRun,
}) {
  async function resolveMovieArtwork({ omdb, tmdb, fileName }) {
    let poster = "",
      backdrop = "";
    if (tmdb?.poster_path) {
      console.log(`BRasa: baixando poster de "${fileName}"...`);
      poster = await downloadTmdbImage(
        tmdb.poster_path,
        "poster",
        omdb.Title,
        omdb.Year,
      ).catch(() => "");
    }
    if (!poster) poster = await resolvePoster(omdb, fileName).catch(() => "");
    if (tmdb?.backdrop_path) {
      console.log(`BRasa: baixando backdrop de "${fileName}"...`);
      backdrop = await downloadTmdbImage(
        tmdb.backdrop_path,
        "backdrop",
        omdb.Title,
        omdb.Year,
      ).catch(() => "");
    }
    return { poster, backdrop };
  }

  async function downloadTmdbImage(imagePath, type, title, year) {
    const relativePath = `assets/${type === "poster" ? "posters" : "backdrops"}/${slugify(`${title}-${year || ""}-${type}`)}.jpg`,
      absolutePath = path.join(rootDir, relativePath);
    if ((await isNonemptyFile(absolutePath)) || isDryRun) return relativePath;
    const response = await fetch(
        `https://image.tmdb.org/t/p/${type === "poster" ? "w780" : "w1280"}${imagePath}`,
        { signal: AbortSignal.timeout(10_000) },
      ),
      mime = response.headers.get("content-type") || "";
    if (!response.ok || !mime.startsWith("image/")) return "";
    await fs.mkdir(type === "poster" ? postersDir : backdropsDir, {
      recursive: true,
    });
    await fs.writeFile(absolutePath, Buffer.from(await response.arrayBuffer()));
    return relativePath;
  }

  async function resolvePoster(omdb, fileName) {
    if (!omdb.Poster || omdb.Poster === "N/A") return "";

    const slug = slugify(`${omdb.Title}-${omdb.Year || ""}`);
    const extension = path.extname(new URL(omdb.Poster).pathname) || ".jpg";
    const relativePath = `assets/posters/${slug}${extension}`;
    const absolutePath = path.join(rootDir, relativePath);

    if (await isNonemptyFile(absolutePath)) return relativePath;
    if (isDryRun) return relativePath;

    const response = await fetch(omdb.Poster, { signal: AbortSignal.timeout(10_000) });
    const mime = response.headers.get("content-type") || "";
    if (!response.ok || !mime.startsWith("image/")) {
      console.log(`BRasa: nao consegui baixar poster de "${fileName}".`);
      return "";
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    await fs.mkdir(postersDir, { recursive: true });
    await fs.writeFile(absolutePath, bytes);
    return relativePath;
  }

  return { resolveMovieArtwork, downloadTmdbImage, resolvePoster };
}

async function isNonemptyFile(file) {
  const stat = await fs.stat(file).catch(() => null);
  return Boolean(stat?.isFile() && stat.size > 0);
}
