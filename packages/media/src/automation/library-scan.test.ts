import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createMediaApp } from "#server/app.ts";
import { fixture, headers } from "#server/http.test-support.ts";
import { CAPACITY_ROOTS } from "#shared/capacity/contract.ts";
import { resolveLibraryCollectRoots } from "./library-scan.ts";
import { createTmdbCatalogResolver } from "./library-scan/adapters.ts";
import {
  extractTmdbId,
  isVideoFile,
  parseMoviePath,
  parseTvPath,
  shouldSkipEntry,
} from "./library-scan/parse.ts";
import { defaultLibraryScanRoots } from "./library-scan/run.ts";
import { scanMediaLibrary } from "#testing/library-scan.ts";
import type { LibraryScanDatabase } from "./library-scan/store.ts";

let tempRoot: string | null = null;

afterEach(async () => {
  if (tempRoot !== null) {
    await rm(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  }
});

async function readMtime(filePath: string): Promise<number> {
  const info = await stat(filePath);
  return info.mtimeMs;
}

describe("library-scan path parsing", () => {
  test("recognizes video extensions and skips hidden/control entries", () => {
    for (const ext of [".mkv", ".mp4", ".m4v", ".avi", ".mov", ".ts", ".webm"])
      expect(isVideoFile(`movie${ext}`)).toBe(true);
    expect(isVideoFile("movie.MKV")).toBe(true);
    expect(isVideoFile("poster.jpg")).toBe(false);
    expect(isVideoFile("subtitles.en.srt")).toBe(false);

    expect(shouldSkipEntry(".media-control")).toBe(true);
    expect(shouldSkipEntry(".plexignore")).toBe(true);
    expect(shouldSkipEntry("@Recycle")).toBe(true);
    expect(shouldSkipEntry("@eaDir")).toBe(true);
    expect(shouldSkipEntry("Thumbs.db")).toBe(true);
    expect(shouldSkipEntry("Dune (2021) {tmdb-438631}")).toBe(false);
  });

  test("extracts {tmdb-<id>} tags from folder or file names", () => {
    expect(extractTmdbId("Dune (2021) {tmdb-438631}/Dune (2021).mkv")).toBe(
      438_631,
    );
    expect(
      extractTmdbId("Arrival (2016)/Arrival (2016) {tmdb-329865}.mkv"),
    ).toBe(329_865);
    expect(extractTmdbId("No Tag (2020)/No Tag.mkv")).toBeNull();
  });

  test("parses movie title, year, and optional tmdbId", () => {
    const tagged = parseMoviePath(
      "/data/movies/Dune (2021) {tmdb-438631}/Dune (2021) 2160p Remux.mkv",
      "Dune (2021) {tmdb-438631}/Dune (2021) 2160p Remux.mkv",
    );
    expect(tagged).toMatchObject({
      kind: "movie",
      tmdbId: 438_631,
      title: "Dune",
      year: 2021,
    });

    const untagged = parseMoviePath(
      "/data/movies/Arrival (2016)/Arrival.2016.1080p.BluRay.mkv",
      "Arrival (2016)/Arrival.2016.1080p.BluRay.mkv",
    );
    expect(untagged).toMatchObject({
      kind: "movie",
      tmdbId: null,
      title: "Arrival",
      year: 2016,
    });
  });

  test("parses TV show folder, season, and single/multi episodes", () => {
    const single = parseTvPath(
      "/data/tv/Severance (2022) {tmdb-95396}/Season 01/Severance - S01E02 - Half Loop.mkv",
      "Severance (2022) {tmdb-95396}/Season 01/Severance - S01E02 - Half Loop.mkv",
    );
    expect(single).toMatchObject({
      kind: "episode",
      tmdbId: 95_396,
      seriesTitle: "Severance",
      year: 2022,
      seasonNumber: 1,
      episodeNumbers: [2],
    });

    const multi = parseTvPath(
      "/data/tv/Andor (2022)/Season 01/Andor.S01E01-E02.1080p.WEB-DL.mkv",
      "Andor (2022)/Season 01/Andor.S01E01-E02.1080p.WEB-DL.mkv",
    );
    expect(multi).toMatchObject({
      kind: "episode",
      tmdbId: null,
      seriesTitle: "Andor",
      year: 2022,
      seasonNumber: 1,
      episodeNumbers: [1, 2],
    });

    expect(
      parseTvPath(
        "/data/tv/Severance (2022)/extras/featurette.mkv",
        "Severance (2022)/extras/featurette.mkv",
      ),
    ).toBeNull();
  });
});

describe("scanMediaLibrary (read-only walk & unresolvable handling)", () => {
  test("defaults library scan and collection roots to /data/movies and /data/tv and excludes /downloads", () => {
    const scanRoots = defaultLibraryScanRoots();
    expect(scanRoots).toEqual(["/data/movies", "/data/tv"]);
    expect(scanRoots).not.toContain(CAPACITY_ROOTS.downloads);

    const collectRoots = resolveLibraryCollectRoots();
    expect(collectRoots.map((entry) => entry.dir)).toEqual([
      "/data/movies",
      "/data/tv",
    ]);
    expect(collectRoots.map((entry) => entry.dir)).not.toContain(
      CAPACITY_ROOTS.downloads,
    );
  });

  test("skips control dirs, non-video files, and missing-tmdbId files without touching disk", async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "media-library-scan-"));
    const moviesRoot = path.join(tempRoot, "movies");
    const tvRoot = path.join(tempRoot, "tv");
    const controlDir = path.join(moviesRoot, ".media-control");
    const untaggedDir = path.join(moviesRoot, "Unknown Film (2024)");
    const tvExtraDir = path.join(tvRoot, "Severance (2022)", "extras");
    await Promise.all([
      mkdir(controlDir, { recursive: true }),
      mkdir(untaggedDir, { recursive: true }),
      mkdir(tvExtraDir, { recursive: true }),
    ]);
    const untaggedFile = path.join(untaggedDir, "Unknown Film (2024).mkv");
    const extraFile = path.join(tvExtraDir, "featurette.mkv");
    await Promise.all([
      Bun.write(path.join(controlDir, "ignored.mkv"), "control"),
      Bun.write(path.join(untaggedDir, "poster.jpg"), "img"),
      Bun.write(untaggedFile, "untagged"),
      Bun.write(extraFile, "extra"),
    ]);
    const before = await Promise.all([
      readMtime(untaggedFile),
      readMtime(extraFile),
    ]);

    const db: LibraryScanDatabase = {
      libraryAsset: { findMany: () => Promise.resolve([]) },
      mediaItem: { findMany: () => Promise.resolve([]) },
      $transaction: () => {
        throw new Error("Unexpected DB write for skipped files");
      },
    };

    const result = await scanMediaLibrary(db, { moviesRoot, tvRoot });
    expect(result).toEqual({
      scannedFiles: 2,
      adoptedMovies: 0,
      adoptedEpisodes: 0,
      updatedAssets: 0,
      removedFiles: 0,
      skippedFiles: [
        {
          relativePath: "Unknown Film (2024)/Unknown Film (2024).mkv",
          reason: "missing_tmdb_id",
        },
        {
          relativePath: "Severance (2022)/extras/featurette.mkv",
          reason: "unparseable_path",
        },
      ],
      errors: [],
    });

    const after = await Promise.all([
      readMtime(untaggedFile),
      readMtime(extraFile),
    ]);
    expect(after).toEqual(before);
    const controlEntries = await readdir(controlDir);
    expect(controlEntries).toEqual(["ignored.mkv"]);
  });
});

describe("POST /api/v1/manage/library/scan", () => {
  test("requires owner authentication and returns the scan summary JSON", async () => {
    const summary = {
      scannedFiles: 2,
      adoptedMovies: 1,
      adoptedEpisodes: 1,
      updatedAssets: 0,
      removedFiles: 0,
      skippedFiles: [],
      errors: [],
    };
    const scan = vi.fn(() => Promise.resolve(summary));

    const { dependencies: memberDeps } = fixture();
    memberDeps.libraryScan = { scan };
    const memberApp = createMediaApp(memberDeps);
    const denied = await memberApp.request("/api/v1/manage/library/scan", {
      method: "POST",
      headers,
    });
    expect(denied.status).toBe(403);
    expect(scan).not.toHaveBeenCalled();

    const { dependencies: ownerDeps } = fixture();
    const authenticate = ownerDeps.auth.authenticate;
    ownerDeps.auth.authenticate = async (token) => {
      const current = await authenticate(token);
      return { ...current, actor: { ...current.actor, role: "owner" } };
    };
    ownerDeps.libraryScan = { scan };
    const ownerApp = createMediaApp(ownerDeps);
    const allowed = await ownerApp.request("/api/v1/manage/library/scan", {
      method: "POST",
      headers,
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual(summary);
    expect(scan).toHaveBeenCalledOnce();
  });
});

const series = (id: number, name: string, date: string, country: string) => ({
  media_type: "tv" as const,
  id,
  name,
  original_name: name,
  overview: "",
  first_air_date: date,
  poster_path: null,
  backdrop_path: null,
  original_language: "en",
  origin_country: [country],
});

const resolveFolder = async (
  folder: string,
  results: ReturnType<typeof series>[],
) => {
  const search = vi.fn(() =>
    Promise.resolve({ page: 1, totalPages: 1, results }),
  );
  const relative = `${folder}/Show - S01E01 - Pilot.mkv`;
  const parsed = parseTvPath(`/data/tv/${relative}`, relative);
  if (parsed === null) throw new Error("Expected a parseable episode path");
  return await createTmdbCatalogResolver({ search })(parsed);
};

describe("live cutover regression cases", () => {
  test("parses episode titles starting with digits without mis-reading an episode range", () => {
    for (const [rel, season, ep] of [
      [
        "Chernobyl (2019) {tmdb-87108}/Season 01/Chernobyl - S01E01 - 12345.mkv",
        1,
        1,
      ],
      ["House/House - S06E13 - 5 to 9 WEBDL-1080p.mkv", 6, 13],
      [
        "Parks and Recreation/Parks and Recreation - S07E01 - 2017 Bluray-1080p.mp4",
        7,
        1,
      ],
      ["Portlandia/Portlandia - S04E09 - 3D Printer WEBDL-1080p.mkv", 4, 9],
      ["Portlandia/Portlandia - S05E05 - 4th of July WEBDL-1080p.mkv", 5, 5],
    ] as const) {
      const parsed = parseTvPath(`/data/tv/${rel}`, rel);
      expect(parsed).not.toBeNull();
      expect(parsed?.seasonNumber).toBe(season);
      expect(parsed?.episodeNumbers).toEqual([ep]);
    }
  });

  test("a region qualifier selects the remake from that country, never the older original", async () => {
    const offices = [
      series(2996, "The Office", "2001-07-09", "GB"),
      series(2316, "The Office", "2005-03-24", "US"),
    ];
    expect(await resolveFolder("The Office (US)", offices)).toMatchObject({
      tmdbId: 2316,
    });
    expect(await resolveFolder("The Office (UK)", offices)).toMatchObject({
      tmdbId: 2996,
    });
    expect(await resolveFolder("The Office (AU)", offices)).toBeNull();
  });

  test("a year picks one namesake and a bare ambiguous name is never guessed", async () => {
    const silos = [
      series(125_988, "Silo", "2023-05-04", "US"),
      series(256_215, "Silo", "2017-01-01", "US"),
    ];
    expect(await resolveFolder("Silo (2023)", silos)).toMatchObject({
      tmdbId: 125_988,
    });
    expect(await resolveFolder("Silo", silos)).toBeNull();
  });
});
