import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMovies } from "../data/movies.js";
import { movieIdentities, mergeMovieAliases } from "../server/tv-movie-identity.mjs";
import { validateProfileState } from "../server/profile-contract.mjs";
import { createTvCatalogService } from "../server/tv-catalog-service.mjs";

const same = [
  { id: "50", video: "assets/movies/example.mkv", contentRating: "6" },
  { id: "3", video: "assets/movies/Example.mkv", contentRating: "6" },
];
const identities = movieIdentities(same);
assert.equal(identities.aliases.get("movie:50"), "movie:3");
assert.equal(movieIdentities(same, { "movie:50": "blocked" }).aliases.size, 0);
const merged = mergeMovieAliases(validateProfileState({
  favorites: ["movie:50"],
  progress: {
    "movie:3": { currentTime: 10, updatedAt: "2026-10-01T12:00:00Z" },
    "movie:50": { currentTime: 40, updatedAt: "2026-10-02T12:00:00Z" },
  },
}), identities.aliases);
assert.deepEqual(merged.favorites, ["movie:3"]);
assert.equal(merged.progress["movie:3"].currentTime, 40);
assert.equal(merged.progress["movie:3"].mediaId, "3");

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceMovies = getMovies();
const service = createTvCatalogService({
  readUserState: async () => ({
    profiles: [{ id: "audit", name: "Auditoria", kind: "adult" }],
    states: {},
  }),
  tvLibraryCache: {
    load: async () => ({ movies: sourceMovies, series: [], collections: [] }),
  },
});
const catalog = await service.tvCatalog({ allowedProfileIds: [] }, "audit");
const accessible = sourceMovies.filter(
  (movie) =>
    movie.video &&
    (movie.fileStatus === "source-offline" ||
      (movie.playable !== false && movie.fileStatus !== "missing-file")),
);
const uniqueVideos = new Set(
  accessible.map((movie) => movie.video.replaceAll("\\", "/").toLowerCase()),
);

assert.equal(catalog.movies.length, uniqueVideos.size, "A TV deve mostrar cada arquivo de filme uma vez.");
const withPosters = catalog.movies.filter(movie => movie.poster);
assert.ok(withPosters.length, "O catálogo de teste deve incluir capas para verificar.");
for (const movie of withPosters) {
  const artworkRoot = path.resolve(process.env.BRASA_TEST_ARTWORK_ROOT || rootDir);
  const posterPath = path.resolve(artworkRoot, movie.poster);
  assert.ok(posterPath.startsWith(`${artworkRoot}${path.sep}`), `${movie.title} usa uma capa fora do BRasa.`);
  const bytes = await fs.readFile(posterPath);
  const signature = bytes.subarray(0, 8).toString("hex");
  assert.ok(
    bytes.length > 1_000 &&
      (signature.startsWith("ffd8ff") ||
        signature.startsWith("89504e47") ||
        signature.startsWith("52494646")),
    `${movie.title} tem uma capa vazia ou inválida.`,
  );
}

console.log(`Catálogo da TV: ${catalog.movies.length} filmes únicos e capas cadastradas verificadas.`);
