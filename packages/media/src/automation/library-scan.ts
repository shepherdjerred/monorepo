import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CAPACITY_ROOTS } from "#shared/capacity/contract.ts";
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

export type LibraryScanOptions = {
  moviesRoot?: string;
  tvRoot?: string;
  resolveCatalog?: CatalogResolver;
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
  resolveCatalog: CatalogResolver | undefined,
): Promise<ResolvedCatalogTarget | null> {
  if (parsed.tmdbId !== null) {
    return {
      tmdbId: parsed.tmdbId,
      title: parsed.kind === "movie" ? parsed.title : parsed.seriesTitle,
      year: parsed.year,
    };
  }
  if (resolveCatalog === undefined) return null;
  return resolveCatalog(parsed);
}

async function scanOneFile(input: {
  db: LibraryScanDatabase;
  kind: "movie" | "tv";
  dir: string;
  rel: string;
  epoch: number;
  resolveCatalog: CatalogResolver | undefined;
  probeFile: FileProber;
  summary: LibraryScanSummary;
}): Promise<void> {
  const abs = path.join(input.dir, ...input.rel.split("/"));
  const parsed =
    input.kind === "movie"
      ? parseMoviePath(abs, input.rel)
      : parseTvPath(abs, input.rel);
  if (parsed === null) {
    input.summary.skippedFiles.push({
      relativePath: input.rel,
      reason: "unparseable_path",
    });
    return;
  }
  try {
    const target = await resolveTarget(parsed, input.resolveCatalog);
    if (target === null) {
      input.summary.skippedFiles.push({
        relativePath: input.rel,
        reason: "missing_tmdb_id",
      });
      return;
    }
    const facts = await input.probeFile(abs);
    if (parsed.kind === "movie") {
      const outcome = await adoptMovie(input.db, {
        parsed,
        target,
        facts,
        epoch: input.epoch,
      });
      if (outcome.adopted) input.summary.adoptedMovies++;
      if (outcome.updated) input.summary.updatedAssets++;
      return;
    }
    const outcome = await adoptEpisodes(input.db, {
      parsed,
      target,
      facts,
      epoch: input.epoch,
    });
    input.summary.adoptedEpisodes += outcome.adoptedCount;
    if (outcome.updated) input.summary.updatedAssets++;
  } catch (error) {
    input.summary.errors.push({
      relativePath: input.rel,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Read-only filesystem scanner that idempotently adopts existing movies & TV files. */
export async function scanMediaLibrary(
  db: LibraryScanDatabase,
  options: LibraryScanOptions = {},
): Promise<LibraryScanSummary> {
  const moviesRoot = options.moviesRoot ?? CAPACITY_ROOTS.movies;
  const tvRoot = options.tvRoot ?? CAPACITY_ROOTS.tv;
  const probeFile = options.probeFile ?? defaultProbeFile;
  const runtime = await db.mediaRuntimeState.findUnique({
    where: { id: "singleton" },
  });
  const epoch = runtime?.recoveryEpoch ?? 0;
  const summary: LibraryScanSummary = {
    scannedFiles: 0,
    adoptedMovies: 0,
    adoptedEpisodes: 0,
    updatedAssets: 0,
    skippedFiles: [],
    errors: [],
  };
  const roots: readonly { kind: "movie" | "tv"; dir: string }[] = [
    { kind: "movie", dir: moviesRoot },
    { kind: "tv", dir: tvRoot },
  ];
  for (const root of roots) {
    const files = await walkVideoFiles(root.dir);
    for (const rel of files) {
      summary.scannedFiles++;
      await scanOneFile({
        db,
        kind: root.kind,
        dir: root.dir,
        rel,
        epoch,
        resolveCatalog: options.resolveCatalog,
        probeFile,
        summary,
      });
    }
  }
  return summary;
}
