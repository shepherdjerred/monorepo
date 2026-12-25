import { mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { assembleMetaServing } from "#src/meta/meta-assemble.ts";
import {
  MAX_ROLLUP_SLICE_ROWS,
  readRollupRows,
} from "#src/meta/meta-rollup-query.ts";
import { linkTreeContents } from "#src/report-lake/link-tree.ts";
import {
  championFilePath,
  DEFAULT_META_THRESHOLDS,
  matchupFilePath,
  META_SERVING_DIR,
  MetaManifestSchema,
  type MetaThresholds,
} from "@scout-for-lol/data/meta/meta-serving.ts";
import {
  META_PARTIALS_TABLE,
  META_PARTIALS_VERSION,
  parquetFiles,
} from "#src/report-lake/crawl/meta-partials.ts";
import { withMaintenanceDuckDBConnection } from "#src/reports/duckdb/instance.ts";

/**
 * The roll-up: sums a build's daily partials over its retained days and
 * writes the serving JSON (`meta-serving.ts`) into that same build.
 *
 * The sums are read a slice at a time (`meta-rollup-query.ts`), so scratch use
 * doesn't grow with the retained days.
 *
 * It runs inside the build that is about to be published, after crawl
 * erasure, never against `CURRENT`: the JSON is then exactly the sum of the
 * partials the build publishes. It replaces the build's `meta/v1` wholesale,
 * so it is idempotent and a stale file cannot survive a run. It is written to
 * a staging directory and renamed into place, so a failed run leaves the
 * build's previous serving files (a hardlinked copy of the published ones)
 * or none, never half of a new set.
 */

const ROLLUP_TIMEOUT_MS = 30 * 60 * 1000;

const LaneDaySchema = z.object({ day: z.string() });

/**
 * The ingest days whose partials hold lane rows, read from the `ingest_day=`
 * directory each file sits in. Days crawled before the crawl kept timeline
 * checkpoints have none, so this is the real window of every lane figure.
 */
const LANE_DAYS_SQL = `
SELECT DISTINCT CAST(ingest_day AS VARCHAR) AS day
FROM read_parquet($1, hive_partitioning = true)
WHERE kind = 'lane'
ORDER BY day`;

export type MetaRollupSummary = {
  written: boolean;
  days: number;
  champions: number;
  tierFiles: number;
  slices: number;
};

async function currentPartialFiles(
  buildDir: string,
): Promise<{ files: string[]; days: string[] }> {
  const root = path.join(buildDir, META_PARTIALS_TABLE);
  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { files: [], days: [] };
    }
    throw error;
  }
  const prefix = `partials-v${META_PARTIALS_VERSION.toString()}-`;
  const files: string[] = [];
  const days: string[] = [];
  for (const name of names.toSorted()) {
    if (!name.startsWith("ingest_day=")) continue;
    const dayFiles = await parquetFiles(path.join(root, name), prefix);
    if (dayFiles.length === 0) continue;
    days.push(name.slice("ingest_day=".length));
    files.push(...dayFiles);
  }
  return { files, days };
}

async function writeJson(root: string, relative: string, value: unknown) {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await Bun.write(target, `${JSON.stringify(value)}\n`);
}

/**
 * Sum the build's partials and replace its `meta/v1` with the serving files.
 * A build with no partials has no serving files: any carried copy is removed
 * rather than left to describe data the build no longer holds.
 */
export async function rollUpMeta(input: {
  buildDir: string;
  buildId: string;
  now: Date;
  thresholds?: MetaThresholds;
  /** How many partial rows one query sums, on average. */
  maxRowsPerSlice?: number;
  abortSignal?: AbortSignal | undefined;
}): Promise<MetaRollupSummary> {
  const thresholds = input.thresholds ?? DEFAULT_META_THRESHOLDS;
  const servingDir = path.join(input.buildDir, META_SERVING_DIR);
  const metaRoot = path.dirname(servingDir);
  const { files, days } = await currentPartialFiles(input.buildDir);
  if (files.length === 0) {
    await rm(metaRoot, { recursive: true, force: true });
    return { written: false, days: 0, champions: 0, tierFiles: 0, slices: 0 };
  }
  const { rows, laneDays } = await withMaintenanceDuckDBConnection(
    async (session) => {
      const summed = await readRollupRows(session, files, {
        thresholds,
        maxRowsPerSlice: input.maxRowsPerSlice ?? MAX_ROLLUP_SLICE_ROWS,
      });
      const lane = await session.run(LANE_DAYS_SQL, [session.list(files)]);
      return {
        rows: summed,
        laneDays: lane.map((row) => LaneDaySchema.parse(row).day),
      };
    },
    {
      timeoutMs: ROLLUP_TIMEOUT_MS,
      ...(input.abortSignal === undefined
        ? {}
        : { abortSignal: input.abortSignal }),
    },
  );
  input.abortSignal?.throwIfAborted();
  const serving = assembleMetaServing({
    rows,
    days,
    laneDays,
    buildId: input.buildId,
    now: input.now,
    thresholds,
  });

  const staging = path.join(input.buildDir, `.meta-${input.buildId}`);
  await rm(staging, { recursive: true, force: true });
  await writeJson(staging, "manifest.json", serving.manifest);
  for (const [relative, file] of serving.tiers) {
    await writeJson(staging, relative, file);
  }
  for (const [championId, file] of serving.champions) {
    await writeJson(staging, championFilePath(championId), file);
  }
  for (const [championId, file] of serving.matchups) {
    await writeJson(staging, matchupFilePath(championId), file);
  }
  // The old directory holds hardlinks shared with the published build:
  // unlinking them leaves that build's files alone.
  await rm(metaRoot, { recursive: true, force: true });
  await mkdir(metaRoot, { recursive: true });
  await rename(staging, servingDir);
  return {
    written: true,
    days: days.length,
    champions: serving.champions.size,
    tierFiles: serving.tiers.size,
    slices: [...serving.champions.values()].reduce(
      (total, file) => total + file.slices.length,
      0,
    ),
  };
}

/**
 * The serving manifest of a published build, or undefined when it has none
 * this checkout can serve (another serving version is not worth keeping).
 */
async function readServingManifest(buildDir: string) {
  const file = Bun.file(path.join(buildDir, META_SERVING_DIR, "manifest.json"));
  if (!(await file.exists())) return;
  const raw: unknown = await file.json();
  const parsed = MetaManifestSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The roll-up for a build that may still lack crawl days.
 *
 * While days are pending, serving files the published build summed over more
 * days stay in place, so champion pages never lose days to a catch-up. They
 * are not kept past an erasure (`erasedSince`): a count must not outlive the
 * match it came from. A complete build always rolls up.
 */
export async function rollUpOrKeepMeta(input: {
  previousDir: string | undefined;
  buildDir: string;
  buildId: string;
  now: Date;
  pendingDays: readonly string[];
  erasedSince: (generatedAt: Date) => Promise<boolean>;
  abortSignal?: AbortSignal | undefined;
}): Promise<{ kept: boolean; summary: MetaRollupSummary | undefined }> {
  if (input.pendingDays.length > 0 && input.previousDir !== undefined) {
    const previous = await readServingManifest(input.previousDir);
    const { days } = await currentPartialFiles(input.buildDir);
    if (
      previous !== undefined &&
      previous.source.days > days.length &&
      !(await input.erasedSince(new Date(previous.generatedAt)))
    ) {
      const servingDir = path.join(input.buildDir, META_SERVING_DIR);
      await rm(path.dirname(servingDir), { recursive: true, force: true });
      await linkTreeContents(
        path.join(input.previousDir, META_SERVING_DIR),
        servingDir,
      );
      return { kept: true, summary: undefined };
    }
  }
  return { kept: false, summary: await rollUpMeta(input) };
}
