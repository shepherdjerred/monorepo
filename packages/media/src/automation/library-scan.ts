import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CAPACITY_ROOTS } from "#shared/capacity/contract.ts";
import type { CollectedLibraryDiskFile } from "#shared/library-scan/contract.ts";
import { defaultProbeFile } from "./library-scan/adapters.ts";
import {
  isVideoFile,
  parseMoviePath,
  parseTvPath,
  shouldSkipEntry,
  type CatalogResolver,
  type FileProber,
  type ParsedLibraryFile,
  type ResolvedCatalogTarget,
} from "./library-scan/parse.ts";
import { loadRecordedTargets } from "./library-scan/recorded.ts";
import {
  adoptEpisodes,
  adoptMovie,
  type LibraryScanDatabase,
} from "./library-scan/store.ts";

export type LibraryScanSummary = {
  scannedFiles: number;
  adoptedMovies: number;
  adoptedEpisodes: number;
  updatedAssets: number;
  skippedFiles: { relativePath: string; reason: string }[];
  errors: { relativePath: string; message: string }[];
};

export type LibraryCollectOptions = {
  moviesRoot?: string;
  tvRoot?: string;
  probeFile?: FileProber;
};

const EnoentSchema = z.object({ code: z.literal("ENOENT") });

async function walkVideoFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];
  const visit = async (dir: string, relPrefix: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (EnoentSchema.safeParse(error).success) return;
      throw error;
    }
    for (const entry of entries) {
      if (shouldSkipEntry(entry.name)) continue;
      const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(full, rel);
      else if (entry.isFile() && isVideoFile(entry.name)) results.push(rel);
    }
  };
  await visit(rootDir, "");
  return results.sort();
}

async function resolveTarget(
  parsed: ParsedLibraryFile,
  recorded: ResolvedCatalogTarget | null,
  resolveCatalog: CatalogResolver | undefined,
): Promise<ResolvedCatalogTarget | null> {
  if (parsed.tmdbId !== null) {
    return {
      tmdbId: parsed.tmdbId,
      title: parsed.kind === "movie" ? parsed.title : parsed.seriesTitle,
      year: parsed.year,
    };
  }
  if (recorded !== null) return recorded;
  if (resolveCatalog === undefined) return null;
  return resolveCatalog(parsed);
}

/** Read-only filesystem walk returning serialized disk file facts (safe for media-files worker). */
export async function collectLibraryDiskFiles(
  options: LibraryCollectOptions = {},
): Promise<CollectedLibraryDiskFile[]> {
  const moviesRoot = options.moviesRoot ?? CAPACITY_ROOTS.movies;
  const tvRoot = options.tvRoot ?? CAPACITY_ROOTS.tv;
  const probeFile = options.probeFile ?? defaultProbeFile;
  const collected: CollectedLibraryDiskFile[] = [];
  const roots: readonly { kind: "movie" | "tv"; dir: string }[] = [
    { kind: "movie", dir: moviesRoot },
    { kind: "tv", dir: tvRoot },
  ];
  for (const root of roots) {
    const files = await walkVideoFiles(root.dir);
    for (const rel of files) {
      const abs = path.join(root.dir, ...rel.split("/"));
      const facts = await probeFile(abs);
      collected.push({
        kind: root.kind,
        relativePath: rel,
        absolutePath: abs,
        facts: { ...facts, sizeBytes: facts.sizeBytes.toString() },
      });
    }
  }
  return collected;
}

async function adoptOneCollectedFile(input: {
  db: LibraryScanDatabase;
  file: CollectedLibraryDiskFile;
  epoch: number;
  recorded: ResolvedCatalogTarget | null;
  resolveCatalog: CatalogResolver | undefined;
  summary: LibraryScanSummary;
}): Promise<void> {
  const { file, summary } = input;
  const parsed =
    file.kind === "movie"
      ? parseMoviePath(file.absolutePath, file.relativePath)
      : parseTvPath(file.absolutePath, file.relativePath);
  if (parsed === null) {
    summary.skippedFiles.push({
      relativePath: file.relativePath,
      reason: "unparseable_path",
    });
    return;
  }
  try {
    const target = await resolveTarget(
      parsed,
      input.recorded,
      input.resolveCatalog,
    );
    if (target === null) {
      summary.skippedFiles.push({
        relativePath: file.relativePath,
        reason: "missing_tmdb_id",
      });
      return;
    }
    const facts = { ...file.facts, sizeBytes: BigInt(file.facts.sizeBytes) };
    if (parsed.kind === "movie") {
      const outcome = await adoptMovie(input.db, {
        parsed,
        target,
        facts,
        epoch: input.epoch,
      });
      if (outcome.adopted) summary.adoptedMovies++;
      if (outcome.updated) summary.updatedAssets++;
      return;
    }
    const outcome = await adoptEpisodes(input.db, {
      parsed,
      target,
      facts,
      epoch: input.epoch,
    });
    summary.adoptedEpisodes += outcome.adoptedCount;
    if (outcome.updated) summary.updatedAssets++;
  } catch (error) {
    summary.errors.push({
      relativePath: file.relativePath,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Adopts pre-collected disk files against PostgreSQL + TMDB without requiring a local /data mount. */
export async function adoptCollectedLibraryFiles(
  db: LibraryScanDatabase,
  files: readonly CollectedLibraryDiskFile[],
  options: { resolveCatalog?: CatalogResolver } = {},
): Promise<LibraryScanSummary> {
  const runtime = await db.mediaRuntimeState.findUnique({
    where: { id: "singleton" },
  });
  const epoch = runtime?.recoveryEpoch ?? 0;
  const summary: LibraryScanSummary = {
    scannedFiles: files.length,
    adoptedMovies: 0,
    adoptedEpisodes: 0,
    updatedAssets: 0,
    skippedFiles: [],
    errors: [],
  };
  const recordedTarget = await loadRecordedTargets(db, files);
  for (const file of files) {
    await adoptOneCollectedFile({
      db,
      file,
      epoch,
      recorded: recordedTarget(file),
      resolveCatalog: options.resolveCatalog,
      summary,
    });
  }
  return summary;
}
