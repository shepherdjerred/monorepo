import {
  COMPETITIVE_PROGRESSION_CATALOG,
  HallQueueFamilyIdSchema,
  HallRecordIdSchema,
  MATCH_LAKE_COLUMNS,
  hallRecordDefinition,
  type HallQueueFamilyId,
  type HallRecordId,
} from "@scout-for-lol/data";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  LeaguePuuidSchema,
  type LeaguePuuid,
} from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";
import { restrictEffectMatchRelation } from "#src/evidence/lake-eligibility.ts";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import {
  buildUnionSource,
  listParam,
  scalarParam,
  withLakeQueryRetry,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";
import { bindParams } from "#src/reports/duckdb/lake/statement.ts";
import {
  HALL_RANK_COUNT,
  hallCellKey,
  type HallTrackedAccount,
} from "./rankings.ts";

const LakeIntSchema = z.union([z.bigint(), z.number()]).transform(Number);

const HallStandingRowSchema = z.strictObject({
  queue_family_id: HallQueueFamilyIdSchema,
  record_id: HallRecordIdSchema,
  val: z.number().nullable(),
  match_id: RiotMatchIdSchema,
  game_end_ms: LakeIntSchema,
  puuid: LeaguePuuidSchema,
});

export type HallStandingLakeRow = z.infer<typeof HallStandingRowSchema>;

const CountRowSchema = z.strictObject({
  scanned_rows: LakeIntSchema,
});

/**
 * Narrow projection over `matches` containing only the dedupe key, eligibility
 * predicates, and the 16 source columns backing the 18 Hall of Fame records.
 */
const HALL_MATCH_LAKE_COLUMNS = {
  match_id: MATCH_LAKE_COLUMNS.match_id,
  puuid: MATCH_LAKE_COLUMNS.puuid,
  participant_id: MATCH_LAKE_COLUMNS.participant_id,
  team_id: MATCH_LAKE_COLUMNS.team_id,
  champion_id: MATCH_LAKE_COLUMNS.champion_id,
  game_end_at: MATCH_LAKE_COLUMNS.game_end_at,
  game_duration_seconds: MATCH_LAKE_COLUMNS.game_duration_seconds,
  queue: MATCH_LAKE_COLUMNS.queue,
  end_of_game_result: MATCH_LAKE_COLUMNS.end_of_game_result,
  early_surrendered: MATCH_LAKE_COLUMNS.early_surrendered,
  kills: MATCH_LAKE_COLUMNS.kills,
  assists: MATCH_LAKE_COLUMNS.assists,
  penta_kills: MATCH_LAKE_COLUMNS.penta_kills,
  total_damage_dealt_to_champions:
    MATCH_LAKE_COLUMNS.total_damage_dealt_to_champions,
  total_damage_taken: MATCH_LAKE_COLUMNS.total_damage_taken,
  damage_self_mitigated: MATCH_LAKE_COLUMNS.damage_self_mitigated,
  creep_score: MATCH_LAKE_COLUMNS.creep_score,
  gold_earned: MATCH_LAKE_COLUMNS.gold_earned,
  total_heals_on_teammates: MATCH_LAKE_COLUMNS.total_heals_on_teammates,
  vision_score: MATCH_LAKE_COLUMNS.vision_score,
  wards_killed: MATCH_LAKE_COLUMNS.wards_killed,
  damage_dealt_to_objectives: MATCH_LAKE_COLUMNS.damage_dealt_to_objectives,
  damage_dealt_to_turrets: MATCH_LAKE_COLUMNS.damage_dealt_to_turrets,
  time_ccing_others: MATCH_LAKE_COLUMNS.time_ccing_others,
  longest_time_spent_living: MATCH_LAKE_COLUMNS.longest_time_spent_living,
  total_time_spent_dead: MATCH_LAKE_COLUMNS.total_time_spent_dead,
} as const;

/**
 * Matches JS `Number((value / (durationSeconds / 60)).toFixed(precision))`.
 *
 * `printf('%.20f', x)` expands the IEEE-754 double to its exact decimal
 * digits before `DECIMAL(38, 20)` + `ROUND(..., precision)` applies
 * round-half-away-from-zero, avoiding `ROUND(double * 100) / 100`
 * double-rounding drift (e.g. `2 / (1600 / 60) = 0.074999999999999997...`
 * rounding to `0.07` in JS vs `0.08` under naive float `ROUND`).
 */
function perMinuteSql(column: string, precision: number): string {
  const raw = `CAST(e.${column} AS DOUBLE) / (CAST(e.game_duration_seconds AS DOUBLE) / 60.0)`;
  return `ROUND(CAST(printf('%.20f', ${raw}) AS DECIMAL(38, 20)), ${precision.toString()})::DOUBLE`;
}

function recordSqlExpression(recordId: HallRecordId): string {
  const precision = hallRecordDefinition(recordId).precision;
  switch (recordId) {
    case "kills":
      return "CAST(e.kills AS DOUBLE)";
    case "assists":
      return "CAST(e.assists AS DOUBLE)";
    case "pentakills":
      return "CAST(e.penta_kills AS DOUBLE)";
    case "champion_damage":
      return "CAST(e.total_damage_dealt_to_champions AS DOUBLE)";
    case "champion_damage_per_minute":
      return perMinuteSql("total_damage_dealt_to_champions", precision);
    case "damage_taken":
      return "CAST(e.total_damage_taken AS DOUBLE)";
    case "damage_mitigated":
      return "CAST(e.damage_self_mitigated AS DOUBLE)";
    case "cs":
      return "CAST(e.creep_score AS DOUBLE)";
    case "cs_per_minute":
      return perMinuteSql("creep_score", precision);
    case "gold_earned":
      return "CAST(e.gold_earned AS DOUBLE)";
    case "teammate_healing":
      return "CAST(e.total_heals_on_teammates AS DOUBLE)";
    case "vision_score":
      return "CAST(e.vision_score AS DOUBLE)";
    case "wards_cleared":
      return "CAST(e.wards_killed AS DOUBLE)";
    case "objective_damage":
      return "CAST(e.damage_dealt_to_objectives AS DOUBLE)";
    case "turret_damage":
      return "CAST(e.damage_dealt_to_turrets AS DOUBLE)";
    case "crowd_control_time":
      return "CAST(e.time_ccing_others AS DOUBLE)";
    case "longest_life":
      return "CAST(e.longest_time_spent_living AS DOUBLE)";
    case "total_time_dead":
      return "CAST(e.total_time_spent_dead AS DOUBLE)";
  }
}

const METRIC_CASE_SQL = COMPETITIVE_PROGRESSION_CATALOG.hall.records
  .map((record) => `WHEN '${record.id}' THEN ${recordSqlExpression(record.id)}`)
  .join("\n        ");

const RANKING_SQL = `
WITH
  hall_accounts AS (
    SELECT
      unnest(?)::VARCHAR AS puuid,
      CAST(unnest(?) AS BIGINT) AS tracking_started_ms,
      CAST(unnest(?) AS INTEGER) AS account_id
  ),
  hall_queue_families AS (
    SELECT
      unnest(?)::VARCHAR AS queue,
      unnest(?)::VARCHAR AS queue_family_id
  ),
  hall_target_cells AS (
    SELECT
      unnest(?)::VARCHAR AS queue_family_id,
      unnest(?)::VARCHAR AS record_id
  ),
  eligible AS (
    SELECT
      qf.queue_family_id,
      m.match_id,
      epoch_ms(m.game_end_at)::BIGINT AS game_end_ms,
      m.puuid,
      a.account_id,
      m.game_duration_seconds,
      m.kills,
      m.assists,
      m.penta_kills,
      m.total_damage_dealt_to_champions,
      m.total_damage_taken,
      m.damage_self_mitigated,
      m.creep_score,
      m.gold_earned,
      m.total_heals_on_teammates,
      m.vision_score,
      m.wards_killed,
      m.damage_dealt_to_objectives,
      m.damage_dealt_to_turrets,
      m.time_ccing_others,
      m.longest_time_spent_living,
      m.total_time_spent_dead
    FROM matches_for_progression m
    INNER JOIN hall_accounts a
      ON a.puuid = m.puuid
      AND epoch_ms(m.game_end_at)::BIGINT >= a.tracking_started_ms
    INNER JOIN hall_queue_families qf
      ON qf.queue = m.queue
  ),
  candidates AS (
    SELECT
      e.queue_family_id,
      t.record_id,
      e.match_id,
      e.game_end_ms,
      e.puuid,
      e.account_id,
      CASE t.record_id
        ${METRIC_CASE_SQL}
      END AS val
    FROM eligible e
    INNER JOIN hall_target_cells t
      ON t.queue_family_id = e.queue_family_id
  ),
  filtered AS (
    SELECT *
    FROM candidates
    WHERE val IS NULL OR NOT (record_id = 'pentakills' AND val <= 0)
  ),
  holder_earliest AS (
    SELECT
      queue_family_id,
      record_id,
      val,
      match_id,
      game_end_ms,
      puuid,
      account_id
    FROM filtered
    QUALIFY row_number() OVER (
      PARTITION BY queue_family_id, record_id, val, puuid
      ORDER BY game_end_ms ASC, match_id ASC
    ) = 1
  ),
  ranked AS (
    SELECT
      queue_family_id,
      record_id,
      val,
      match_id,
      game_end_ms,
      puuid,
      account_id,
      dense_rank() OVER (
        PARTITION BY queue_family_id, record_id
        ORDER BY val DESC NULLS FIRST
      ) AS rank_index
    FROM holder_earliest
  )
SELECT
  queue_family_id,
  record_id,
  val,
  match_id,
  game_end_ms,
  puuid
FROM ranked
WHERE rank_index <= ?
ORDER BY
  queue_family_id ASC,
  record_id ASC,
  val DESC NULLS FIRST,
  game_end_ms ASC,
  match_id ASC,
  account_id ASC
`;

export type HallStandingsBefore = {
  readonly gameEndMs: number;
  readonly matchId: RiotMatchId;
};

type TargetPair = {
  readonly queueFamilyId: HallQueueFamilyId;
  readonly recordId: HallRecordId;
};

type QueueFamilyMapping = {
  readonly queue: string;
  readonly queueFamilyId: HallQueueFamilyId;
};

function resolveTargetPairs(
  targetCellKeys: ReadonlySet<string>,
  recordIds: readonly HallRecordId[],
): TargetPair[] {
  const allowedRecords = new Set(recordIds);
  const pairs: TargetPair[] = [];
  for (const family of COMPETITIVE_PROGRESSION_CATALOG.hall.queueFamilies) {
    for (const recordId of allowedRecords) {
      if (targetCellKeys.has(hallCellKey(family.id, recordId))) {
        pairs.push({ queueFamilyId: family.id, recordId });
      }
    }
  }
  return pairs;
}

function resolveQueueMappings(
  targetPairs: readonly TargetPair[],
): QueueFamilyMapping[] {
  const targetFamilies = new Set(targetPairs.map((pair) => pair.queueFamilyId));
  const mappings: QueueFamilyMapping[] = [];
  for (const family of COMPETITIVE_PROGRESSION_CATALOG.hall.queueFamilies) {
    if (!targetFamilies.has(family.id)) continue;
    for (const queue of family.queues) {
      if (queue === "custom" || queue === "tournament") continue;
      mappings.push({ queue, queueFamilyId: family.id });
    }
  }
  return mappings;
}

function buildMatchesPredicate(options: {
  readonly puuids: readonly LeaguePuuid[];
  readonly queues: readonly string[];
  readonly earliestMs: number;
  readonly before: HallStandingsBefore | undefined;
}): SqlFragment {
  const beforeClause =
    options.before === undefined
      ? ""
      : " AND epoch_ms(game_end_at) <= ? AND match_id <> ? AND (epoch_ms(game_end_at) < ? OR (epoch_ms(game_end_at) = ? AND match_id < ?))";
  return {
    sql:
      "puuid IN (SELECT unnest(?)) " +
      "AND queue IN (SELECT unnest(?)) " +
      "AND end_of_game_result = 'GameComplete' " +
      "AND early_surrendered = false " +
      "AND game_duration_seconds >= 300 " +
      "AND game_end_at IS NOT NULL " +
      "AND epoch_ms(game_end_at) >= ?" +
      beforeClause,
    params: [
      listParam([...options.puuids]),
      listParam([...options.queues]),
      scalarParam(options.earliestMs),
      ...(options.before === undefined
        ? []
        : [
            scalarParam(options.before.gameEndMs),
            scalarParam(options.before.matchId),
            scalarParam(options.before.gameEndMs),
            scalarParam(options.before.gameEndMs),
            scalarParam(options.before.matchId),
          ]),
    ],
  };
}

/**
 * Compute top-`HALL_RANK_COUNT` Hall of Fame standings (with full tie
 * retention and exact JS-parity rounding) in a single DuckDB SQL query over
 * the report lake. Runs outside any Postgres transaction.
 */
export async function queryHallStandings(options: {
  readonly accounts: readonly HallTrackedAccount[];
  readonly targetCellKeys: ReadonlySet<string>;
  readonly recordIds: readonly HallRecordId[];
  readonly before?: HallStandingsBefore | undefined;
  readonly lakeDir?: string | undefined;
  readonly onProgress?: ((rows: number) => void) | undefined;
}): Promise<HallStandingLakeRow[]> {
  if (
    options.accounts.length === 0 ||
    options.targetCellKeys.size === 0 ||
    options.recordIds.length === 0
  ) {
    return [];
  }

  const targetPairs = resolveTargetPairs(
    options.targetCellKeys,
    options.recordIds,
  );
  if (targetPairs.length === 0) return [];

  const queueMappings = resolveQueueMappings(targetPairs);
  if (queueMappings.length === 0) return [];

  const byPuuid = new Map(
    options.accounts.map((account) => [account.puuid, account]),
  );
  const uniqueAccounts = [...byPuuid.values()];
  const earliestMs = uniqueAccounts.reduce(
    (minimum, account) => Math.min(minimum, account.createdTime.getTime()),
    Number.POSITIVE_INFINITY,
  );

  const predicate = buildMatchesPredicate({
    puuids: uniqueAccounts.map((account) => account.puuid),
    queues: queueMappings.map((mapping) => mapping.queue),
    earliestMs,
    before: options.before,
  });

  const rankingParams = [
    listParam(uniqueAccounts.map((account) => account.puuid)),
    listParam(uniqueAccounts.map((account) => account.createdTime.getTime())),
    listParam(uniqueAccounts.map((account) => account.id)),
    listParam(queueMappings.map((mapping) => mapping.queue)),
    listParam(queueMappings.map((mapping) => mapping.queueFamilyId)),
    listParam(targetPairs.map((pair) => pair.queueFamilyId)),
    listParam(targetPairs.map((pair) => pair.recordId)),
    scalarParam(HALL_RANK_COUNT),
  ];

  return await withLakeQueryRetry(
    options.lakeDir ?? resolveLakeDir(),
    async (files) => {
      const source = buildUnionSource({
        parquetFiles: files.matchesParquet,
        stagingFiles: files.matchesStaging,
        columns: HALL_MATCH_LAKE_COLUMNS,
        dedupe: "matches",
        predicate,
      });
      if (source === undefined) {
        options.onProgress?.(0);
        return [];
      }

      const result = await withDuckDBConnection(async (session) => {
        await session.run(
          `CREATE TEMP TABLE matches_for_progression AS ${source.sql}`,
          bindParams(session, source.params),
        );
        await restrictEffectMatchRelation(session, "matches_for_progression");

        let scannedRows: number | undefined;
        if (options.onProgress !== undefined) {
          const [countRow] = await session.run(
            "SELECT count(*)::BIGINT AS scanned_rows FROM matches_for_progression",
          );
          scannedRows = CountRowSchema.parse(countRow).scanned_rows;
        }

        const rawRows = await session.run(
          RANKING_SQL,
          bindParams(session, rankingParams),
        );
        return {
          rows: rawRows.map((row) => HallStandingRowSchema.parse(row)),
          scannedRows,
        };
      });

      if (result.scannedRows !== undefined) {
        options.onProgress?.(result.scannedRows);
      }
      return result.rows;
    },
  );
}
