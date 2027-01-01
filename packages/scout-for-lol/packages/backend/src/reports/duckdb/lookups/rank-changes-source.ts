import { match } from "ts-pattern";
import {
  LeaguePuuidSchema,
  type LeaguePuuid,
  type RankedQueueType,
} from "@scout-for-lol/data";
import type { ScoutQlPlan } from "@scout-for-lol/data/model/scoutql/parse/plan.ts";
import { z } from "zod";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { loadLpChanges } from "#src/league/model/lp-changes.ts";
import { LP_CHANGE_COLUMN } from "#src/reports/duckdb/column-map.ts";
import { buildAccountsSource } from "#src/reports/duckdb/lake/accounts-source.ts";
import type { LakeFiles } from "#src/reports/duckdb/lake/files.ts";
import { runSource } from "#src/reports/duckdb/lake/statement.ts";
import { listParam, type SqlFragment } from "#src/reports/duckdb/lake.ts";
import {
  referencedColumnNames,
  ScanBudgetExceededError,
} from "#src/reports/duckdb/plan-budget.ts";
import { globalLpRefusal } from "#src/reports/duckdb/plan-source.ts";
import type { LakeQueryScope } from "#src/reports/duckdb/scope.ts";
import type { ServerPerson } from "#src/reports/server-people.ts";

/**
 * Where a query's `lp_change` comes from.
 *
 * It is worked out from PostgreSQL as the query runs, with the function the
 * pages use, so the numbers are the same and a game that just ended counts.
 *
 * Only accounts the scope covers are ever read. A global query is refused.
 */

const RANKED_QUEUES: readonly RankedQueueType[] = ["solo", "flex"];

/**
 * The most rank records one report may derive changes from.
 *
 * About seven times what the largest server holds in total, and well under a
 * second of work. A wider question is refused.
 */
export const RANK_RECORD_BUDGET = 25_000;

/** The same columns without a row: no game has a known change. */
const NO_CHANGES: SqlFragment = {
  sql: "SELECT NULL::VARCHAR AS match_id, NULL::VARCHAR AS puuid, NULL::INTEGER AS lp_change WHERE FALSE",
  params: [],
};

export type RankChangesInput = {
  plan: ScoutQlPlan;
  scope: LakeQueryScope;
  files: Pick<LakeFiles, "accountsParquet">;
  serverPeople: readonly ServerPerson[] | undefined;
  range: { start: Date };
  prisma?: ExtendedPrismaClient | undefined;
  abortSignal?: AbortSignal | undefined;
  recordBudget?: number | undefined;
};

/** `undefined` when the plan does not name `lp_change`. */
export async function rankChangesSource(
  input: RankChangesInput,
): Promise<SqlFragment | undefined> {
  if (!referencedColumnNames(input.plan).has(LP_CHANGE_COLUMN)) {
    return undefined;
  }
  return await match(input.scope)
    .with({ kind: "global" }, () => {
      throw globalLpRefusal();
    })
    .with({ kind: "servers" }, { kind: "accounts" }, async () =>
      recordedRankChanges(
        input,
        (input.serverPeople ?? []).map((person) => person.puuid),
      ),
    )
    .with({ kind: "guild" }, async ({ serverId }) => {
      const { accountsParquet } = input.files;
      if (accountsParquet === undefined) {
        return await recordedRankChanges(input, []);
      }
      const source = buildAccountsSource(accountsParquet, serverId);
      const accounts = await runSource({
        source,
        sql: source.sql,
        schema: z.object({ puuid: LeaguePuuidSchema }),
        abortSignal: input.abortSignal,
      });
      return await recordedRankChanges(
        input,
        accounts.map((account) => account.puuid),
      );
    })
    .exhaustive();
}

async function recordedRankChanges(
  input: RankChangesInput,
  puuids: readonly LeaguePuuid[],
): Promise<SqlFragment> {
  const { prisma, range, abortSignal } = input;
  if (prisma === undefined) {
    throw new Error("lp_change needs a database connection.");
  }
  const budget = input.recordBudget ?? RANK_RECORD_BUDGET;
  const records = await prisma.matchRankHistory.count({
    where: { puuid: { in: [...puuids] }, capturedAt: { gte: range.start } },
  });
  abortSignal?.throwIfAborted();
  if (records > budget) {
    throw new ScanBudgetExceededError(
      `This question would work out LP from ${records.toString()} ranked games, over the ${budget.toString()} one report may read. Narrow the time window, or ask about fewer servers.`,
    );
  }
  // Open-ended on purpose: a game counts by when it was created, and its rank
  // is recorded when it ends, which can be after the window closed.
  const games = await loadLpChanges(
    { puuids: [...new Set(puuids)], queues: RANKED_QUEUES, from: range.start },
    prisma,
  );
  abortSignal?.throwIfAborted();
  const changes = games.flatMap(({ matchId, puuid, lpChange }) =>
    lpChange === null ? [] : [{ matchId, puuid, lpChange }],
  );
  // DuckDB cannot bind an empty list: it has no element type.
  if (changes.length === 0) return NO_CHANGES;
  return {
    sql: "SELECT unnest(?::VARCHAR[]) AS match_id, unnest(?::VARCHAR[]) AS puuid, unnest(?::INTEGER[]) AS lp_change",
    params: [
      listParam(changes.map((change) => change.matchId)),
      listParam(changes.map((change) => change.puuid)),
      listParam(changes.map((change) => change.lpChange)),
    ],
  };
}
