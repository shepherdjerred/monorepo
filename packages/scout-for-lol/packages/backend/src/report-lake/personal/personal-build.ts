import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  RiotMatchIdSchema,
  type RawMatch,
  type RiotMatchId,
} from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { decodePersonalMatch } from "#src/league/personal/personal-match-document.ts";
import type { PersonalObjectStore } from "#src/league/personal/personal-object-store.ts";
import { createLogger } from "#src/logger.ts";
import { readBuildFingerprint } from "#src/report-lake/build-manifest.ts";
import { withIdleCompactionLock } from "#src/report-lake/compaction-lock.ts";
import {
  flattenMatch,
  flattenMatchTeamBans,
  flattenMatchTeams,
} from "#src/report-lake/flatten.ts";
import { withUnpublishedBuildCleanup } from "#src/report-lake/fold/unpublished-build.ts";
import { linkTreeContents } from "#src/report-lake/link-tree.ts";
import { NdjsonFileWriter } from "#src/report-lake/ndjson-writer.ts";
import { copyNdjsonToParquet } from "#src/report-lake/parquet/copy-ndjson.ts";
import {
  BUILDS_DIR,
  buildDirPath,
  gcOldBuilds,
  newBuildId,
  readCurrentBuildDir,
  replaceBuild,
} from "#src/report-lake/paths.ts";
import {
  PERSONAL_LAKE_COLUMNS,
  PERSONAL_LAKE_TABLES,
  personalLakeFingerprint,
  personalTableFiles,
  type PersonalLakeTable,
} from "#src/report-lake/personal/personal-lake.ts";
import { columnList } from "#src/reports/duckdb/lake/column-list.ts";
import { withMaintenanceDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { PARQUET_COPY_OPTIONS } from "#src/reports/duckdb/writes/parquet.ts";

const logger = createLogger("report-lake-personal-build");

const GC_KEEP_BUILDS = 2;
/** Games read, and then written, in one step. */
const GAMES_PER_STEP = 200;
const S3_CONCURRENCY = 8;
const COPY_TIMEOUT_MS = 10 * 60 * 1000;

export type PersonalBuildKind = "fold" | "rebuild";

export type PersonalBuildInput = {
  prisma: ExtendedPrismaClient;
  objects: Pick<PersonalObjectStore, "read">;
  lakeDir: string;
  abortSignal?: AbortSignal | undefined;
  onProgress?: ((games: number) => void) | undefined;
};

export type PersonalBuildSummary = {
  kind: PersonalBuildKind;
  /** False when a fold found nothing new. */
  published: boolean;
  games: number;
  /** Games whose file is missing or can't be read. They stay out of the store. */
  unreadable: number;
};

type SavedFile = { riotMatchId: RiotMatchId; objectKey: string };
type GameWriters = Record<PersonalLakeTable, NdjsonFileWriter>;

/**
 * Build the personal store from the saved files and publish it.
 *
 * A fold adds the files no build has yet, and replaces the rows of a game
 * whose file was cleaned again. A rebuild starts from nothing, so it also
 * drops games that no list holds any more. Both read only files that a
 * person's list names, never the whole folder.
 *
 * One of these runs at a time, on a queue of its own. Every heavy step runs
 * under the main store's lock and only while the main build doesn't want it.
 * So a main build waits for one step at most: writing one page of games, or
 * one DuckDB statement over the whole store, which has ten minutes. Files are
 * read before the lock is taken, so a slow bucket holds up nobody.
 *
 * A rebuild that can't read most of its files throws and leaves the published
 * store as it was: the files were lost or not restored, and an almost empty
 * store would hide that.
 */
export async function runPersonalBuild(
  kind: PersonalBuildKind,
  input: PersonalBuildInput,
): Promise<PersonalBuildSummary> {
  const { lakeDir, abortSignal } = input;
  await mkdir(path.join(lakeDir, BUILDS_DIR), { recursive: true });
  const currentDir = await readCurrentBuildDir(lakeDir);
  const canFold =
    currentDir !== undefined &&
    (await readBuildFingerprint(currentDir)) === personalLakeFingerprint();
  const previousDir = kind === "fold" && canFold ? currentDir : undefined;
  if (previousDir !== undefined) {
    const waiting = await nextFiles(input, true);
    if (waiting.length === 0) {
      return { kind, published: false, games: 0, unreadable: 0 };
    }
  }

  const buildId = newBuildId();
  const buildDir = buildDirPath(lakeDir, buildId);
  await mkdir(buildDir, { recursive: true });
  return await withUnpublishedBuildCleanup(buildDir, async (markPublished) => {
    if (previousDir !== undefined) {
      await linkTreeContents(previousDir, buildDir);
      await rm(path.join(buildDir, "manifest.json"), { force: true });
    }
    const { files, unreadable } = await writeGames(
      input,
      buildDir,
      previousDir !== undefined,
    );
    if (previousDir !== undefined && files.length === 0) {
      return { kind, published: false, games: 0, unreadable };
    }
    const summary = {
      kind: previousDir === undefined ? ("rebuild" as const) : kind,
      published: true,
      games: files.length,
      unreadable,
    };
    await Bun.write(
      path.join(buildDir, "manifest.json"),
      JSON.stringify({
        ...summary,
        buildId,
        schemaFingerprint: personalLakeFingerprint(),
        builtAt: new Date().toISOString(),
      }),
    );
    await replaceBuild(lakeDir, buildId, currentDir, abortSignal);
    markPublished();
    await markStaged(input.prisma, files);
    await gcOldBuilds(lakeDir, GC_KEEP_BUILDS);
    logger.info(
      `Published personal build ${buildId} (${summary.kind}): ${files.length.toString()} games, ${unreadable.toString()} unreadable`,
    );
    return summary;
  });
}

const SavedFilesSchema = z.array(
  z.object({ riotMatchId: RiotMatchIdSchema, objectKey: z.string() }),
);

/** Finished files that some list names, in id order after `after`. */
async function nextFiles(
  input: PersonalBuildInput,
  onlyNew: boolean,
  after = "",
): Promise<SavedFile[]> {
  return SavedFilesSchema.parse(
    await input.prisma.$queryRaw`
      SELECT object."riotMatchId", object."objectKey"
      FROM "PersonalMatchObject" AS object
      WHERE object."riotMatchId" > ${after}
        AND object."storedAt" IS NOT NULL
        AND (object."stagedAt" IS NULL OR NOT ${onlyNew})
        AND EXISTS (
          SELECT 1 FROM "PersonalMatch" AS listed
          WHERE listed."riotMatchId" = object."riotMatchId"
            AND listed."store" = 'personal'
        )
      ORDER BY object."riotMatchId"
      LIMIT ${GAMES_PER_STEP}`,
  );
}

/** Only for the file that was read: a file cleaned since then has a new name. */
async function markStaged(
  prisma: ExtendedPrismaClient,
  files: readonly SavedFile[],
): Promise<void> {
  const stagedAt = new Date();
  for (let start = 0; start < files.length; start += GAMES_PER_STEP) {
    const objectKeys = files
      .slice(start, start + GAMES_PER_STEP)
      .map((file) => file.objectKey);
    await prisma.personalMatchObject.updateMany({
      where: { objectKey: { in: objectKeys } },
      data: { stagedAt },
    });
  }
}

/** Write the rows of every file to read into the build's tables. */
async function writeGames(
  input: PersonalBuildInput,
  buildDir: string,
  fold: boolean,
): Promise<{ files: SavedFile[]; unreadable: number }> {
  const { abortSignal } = input;
  const open = (table: PersonalLakeTable) =>
    new NdjsonFileWriter(
      path.join(buildDir, `${table}.ndjson.gz`),
      undefined,
      abortSignal,
    );
  const writers: GameWriters = {
    matches: open("matches"),
    match_teams: open("match_teams"),
    match_team_bans: open("match_team_bans"),
  };
  const read: SavedFile[] = [];
  let unreadable = 0;
  try {
    let page = await nextFiles(input, fold);
    while (page.length > 0) {
      const files = await readFiles(input, page);
      await withIdleCompactionLock(async () => {
        for (const { file, bytes } of files) {
          const match =
            bytes === null ? undefined : decodeGame(bytes, file.riotMatchId);
          if (match === undefined) {
            unreadable += 1;
            continue;
          }
          await writeGame(writers, match);
          read.push(file);
        }
      }, abortSignal);
      input.onProgress?.(read.length);
      page = await nextFiles(input, fold, page.at(-1)?.riotMatchId);
    }
    if (!fold && unreadable > read.length) {
      throw new Error(
        `Only ${read.length.toString()} of ${(read.length + unreadable).toString()} saved files can be read, so the store isn't rebuilt`,
      );
    }
    for (const table of PERSONAL_LAKE_TABLES) await writers[table].close();
    if (fold && read.length > 0) {
      const ids = read.map((file) => file.riotMatchId);
      await withIdleCompactionLock(async () => {
        await dropGames(buildDir, ids, abortSignal);
      }, abortSignal);
    }
    for (const table of PERSONAL_LAKE_TABLES) {
      if (writers[table].rows === 0) continue;
      await withIdleCompactionLock(async () => {
        await copyTable(buildDir, table, writers[table].filePath, abortSignal);
      }, abortSignal);
    }
    return { files: read, unreadable };
  } finally {
    for (const table of PERSONAL_LAKE_TABLES) {
      await writers[table].abort();
      await rm(writers[table].filePath, { force: true });
    }
  }
}

/** `null` for a missing file. A bucket that doesn't answer throws instead. */
async function readFiles(
  input: PersonalBuildInput,
  files: readonly SavedFile[],
): Promise<{ file: SavedFile; bytes: Uint8Array | null }[]> {
  const contents: { file: SavedFile; bytes: Uint8Array | null }[] = [];
  for (let start = 0; start < files.length; start += S3_CONCURRENCY) {
    input.abortSignal?.throwIfAborted();
    contents.push(
      ...(await Promise.all(
        files.slice(start, start + S3_CONCURRENCY).map(async (file) => ({
          file,
          bytes: await input.objects.read(file.objectKey, input.abortSignal),
        })),
      )),
    );
  }
  return contents;
}

/** The reason isn't logged: it can quote the document, and so a player's name. */
function decodeGame(
  bytes: Uint8Array,
  matchId: RiotMatchId,
): RawMatch | undefined {
  try {
    const match = decodePersonalMatch(bytes);
    return match.metadata.matchId === matchId ? match : undefined;
  } catch {
    return undefined;
  }
}

async function writeGame(writers: GameWriters, match: RawMatch): Promise<void> {
  for (const row of flattenMatch(match)) await writers.matches.write(row);
  for (const row of flattenMatchTeams(match)) {
    await writers.match_teams.write(row);
  }
  for (const row of flattenMatchTeamBans(match)) {
    await writers.match_team_bans.write(row);
  }
}

async function copyTable(
  buildDir: string,
  table: PersonalLakeTable,
  sourcePath: string,
  abortSignal: AbortSignal | undefined,
): Promise<void> {
  const outputDirectory = path.join(buildDir, table);
  await mkdir(outputDirectory, { recursive: true });
  await withMaintenanceDuckDBConnection(
    async (session) => {
      await copyNdjsonToParquet(session, {
        sourcePath,
        outputDirectory,
        columns: PERSONAL_LAKE_COLUMNS[table],
        partitionByMonth: false,
      });
    },
    { timeoutMs: COPY_TIMEOUT_MS, ...(abortSignal && { abortSignal }) },
  );
}

const HoldingFileSchema = z.object({ filename: z.string() });
const RowCountSchema = z
  .array(z.object({ rows: z.union([z.bigint(), z.number()]) }))
  .length(1);

/**
 * Take `ids` out of a build's tables, so rows from an older file, which may
 * name someone erased since, never stay beside the new ones. Each file is
 * replaced in this build only; the published build keeps its own.
 */
async function dropGames(
  buildDir: string,
  ids: readonly RiotMatchId[],
  abortSignal: AbortSignal | undefined,
): Promise<void> {
  await withMaintenanceDuckDBConnection(
    async (session) => {
      for (const table of PERSONAL_LAKE_TABLES) {
        const files = personalTableFiles(buildDir, table);
        if (files.length === 0) continue;
        const holding = await session.run(
          "SELECT DISTINCT filename FROM read_parquet($1, filename = true) WHERE match_id IN (SELECT unnest($2))",
          [session.list(files), session.list([...ids])],
        );
        for (const row of holding) {
          const file = HoldingFileSchema.parse(row).filename;
          const kept = path.join(buildDir, `.kept-${path.basename(file)}`);
          await session.run(
            `COPY (SELECT ${columnList(PERSONAL_LAKE_COLUMNS[table])} FROM read_parquet($1) WHERE match_id NOT IN (SELECT unnest($2))) TO '${kept.replaceAll("'", "''")}' (${PARQUET_COPY_OPTIONS})`,
            [file, session.list([...ids])],
          );
          const [left] = RowCountSchema.parse(
            await session.run("SELECT count(*) AS rows FROM read_parquet($1)", [
              kept,
            ]),
          );
          if (Number(left?.rows) === 0) {
            await rm(kept);
            await rm(file);
          } else {
            await rename(kept, file);
          }
        }
      }
    },
    { timeoutMs: COPY_TIMEOUT_MS, ...(abortSignal && { abortSignal }) },
  );
}
