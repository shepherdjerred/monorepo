import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import { NdjsonFileWriter } from "#src/report-lake/ndjson-writer.ts";
import {
  RANK_CHANGE_LAKE_COLUMNS,
  rankChangeRows,
  type RankHistoryRecord,
} from "#src/report-lake/rank-changes/rank-change-rows.ts";
import {
  duckDbColumnsSpec,
  duckDbEmptySelect,
} from "#src/report-lake/schema.ts";
import { withMaintenanceDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { PARQUET_COPY_OPTIONS } from "#src/reports/duckdb/writes/parquet.ts";

/**
 * Writes `rank_changes` into a candidate build from `MatchRankHistory`.
 *
 * Like `accounts`, the table is one file derived whole from PostgreSQL, so a
 * record that arrives late or is corrected needs no handling of its own: the
 * next fold derives every change again. Nothing is staged for it.
 *
 * It is not in `LAKE_TABLE_COLUMNS`. That fingerprint guards tables a fold
 * appends to, where two layouts in one build break every read. This file is
 * replaced whole, so its version is in its name instead and a new version
 * needs no lake migration. An older image links the file it finds into its own
 * builds and never reads it, which keeps a rollback safe.
 */
export const RANK_CHANGES_TABLE = "rank_changes";

/** Raise this when a column or the meaning of `lp_change` changes. */
export const RANK_CHANGES_VERSION = 1;

const FILE_NAME = `v${RANK_CHANGES_VERSION.toString()}.parquet`;

const WRITE_TIMEOUT_MS = 30 * 60 * 1000;
const RECORD_PAGE_SIZE = 1000;

/** Every record, one account at a time, a page of rows in memory at once. */
async function* recordsByAccount(
  prisma: UnscopedPrismaClient,
  abortSignal: AbortSignal | undefined,
): AsyncGenerator<RankHistoryRecord[]> {
  let account: RankHistoryRecord[] = [];
  let last: RankHistoryRecord | undefined;
  for (;;) {
    abortSignal?.throwIfAborted();
    // Seeks past the last row's values rather than using a Prisma cursor, which
    // ends the read early if that row has been deleted.
    const page: RankHistoryRecord[] = await prisma.matchRankHistory.findMany({
      ...(last === undefined
        ? {}
        : {
            where: {
              // Implied by the rest, and what lets the index skip the accounts
              // already read.
              puuid: { gte: last.puuid },
              OR: [
                { puuid: { gt: last.puuid } },
                { puuid: last.puuid, id: { gt: last.id } },
              ],
            },
          }),
      orderBy: [{ puuid: "asc" }, { id: "asc" }],
      take: RECORD_PAGE_SIZE,
      select: {
        id: true,
        matchId: true,
        puuid: true,
        queueType: true,
        rankAfter: true,
        matchGameEndAt: true,
        capturedAt: true,
      },
    });
    for (const record of page) {
      if (last !== undefined && last.puuid !== record.puuid) {
        yield account;
        account = [];
      }
      account.push(record);
      last = record;
    }
    if (page.length < RECORD_PAGE_SIZE) break;
  }
  if (account.length > 0) yield account;
}

/** Returns how many rows were written. */
export async function writeRankChangesParquet(options: {
  prisma: UnscopedPrismaClient;
  buildDir: string;
  abortSignal?: AbortSignal | undefined;
}): Promise<number> {
  const { prisma, buildDir, abortSignal } = options;
  abortSignal?.throwIfAborted();
  const outputDir = path.join(buildDir, RANK_CHANGES_TABLE);
  const tmpPath = path.join(buildDir, `${RANK_CHANGES_TABLE}.ndjson.tmp`);
  const writer = new NdjsonFileWriter(tmpPath, undefined, abortSignal);
  try {
    for await (const records of recordsByAccount(prisma, abortSignal)) {
      for (const row of rankChangeRows(records)) await writer.write(row);
    }
    await writer.close();
    // Unlinks this build's names only; the previous build keeps its file.
    await rm(outputDir, { recursive: true, force: true });
    await mkdir(outputDir);
    const target = path.join(outputDir, FILE_NAME).replaceAll("'", "''");
    await withMaintenanceDuckDBConnection(
      async (session) => {
        // Written even when empty, so a reader can tell "no changes recorded"
        // from a build made before this table existed.
        await (writer.rows === 0
          ? session.run(
              `COPY (${duckDbEmptySelect(RANK_CHANGE_LAKE_COLUMNS)}) TO '${target}' (${PARQUET_COPY_OPTIONS})`,
            )
          : session.run(
              `COPY (SELECT * FROM read_json($1, format='newline_delimited', columns=${duckDbColumnsSpec(RANK_CHANGE_LAKE_COLUMNS)}) ORDER BY puuid, match_id) TO '${target}' (${PARQUET_COPY_OPTIONS})`,
              [tmpPath],
            ));
      },
      {
        timeoutMs: WRITE_TIMEOUT_MS,
        ...(abortSignal === undefined ? {} : { abortSignal }),
      },
    );
    return writer.rows;
  } finally {
    try {
      await writer.abort();
    } finally {
      await rm(tmpPath, { force: true });
    }
  }
}
