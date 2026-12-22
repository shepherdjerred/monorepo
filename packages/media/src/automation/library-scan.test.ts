import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createMediaApp } from "#server/app.ts";
import { fixture, headers } from "#server/http.test-support.ts";
import {
  extractTmdbId,
  isVideoFile,
  parseMoviePath,
  parseTvPath,
  shouldSkipEntry,
} from "./library-scan/parse.ts";
import { scanMediaLibrary } from "./library-scan.ts";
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
      mediaRuntimeState: {
        findUnique: () =>
          Promise.resolve({
            id: "singleton",
            mode: "active",
            reason: null,
            recoveryEpoch: 2,
            version: 1,
            updatedAt: new Date(),
          }),
      },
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
