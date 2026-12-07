import {
  ChallengeContractV1Schema,
  ChallengeCoverageSchema,
  ChallengeProgressSchema,
  buildDistinctGoalProgress,
  challengeNeedsTimeline,
  type ChallengeContractV1,
  type ChallengeCoverage,
  type ChallengeNumericField,
  type ChallengeProgress,
  type ChallengeProgressGoal,
} from "@scout-for-lol/data";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import {
  withDuckDBConnection,
  type DuckDBSession,
} from "#src/reports/duckdb/instance.ts";
import { bindParams } from "#src/reports/duckdb/lake/statement.ts";
import {
  scalarParam,
  withLakeQueryRetry,
  type BoundParam,
} from "#src/reports/duckdb/lake.ts";
import { createChallengeContractLakeRelations } from "#src/reports/duckdb/contracts/match-contract-runtime.ts";
import {
  NUMERIC_FIELD_COLUMN,
  compileChallengePredicateSql,
  type CompiledChallengePredicate,
} from "#src/progression/challenges/predicate-compiler.ts";
import { z } from "zod";

const LakeIntSchema = z.union([z.bigint(), z.number()]).transform(Number);
const NullableLakeIntSchema = z
  .union([z.bigint(), z.number()])
  .nullable()
  .transform((value) => (value === null ? null : Number(value)));

const DistinctRowSchema = z.strictObject({
  dim: z.enum(["champion", "role", "queue"]),
  val: z.string(),
});

type DistinctDimension = z.infer<typeof DistinctRowSchema>["dim"];

type GoalRequirements = {
  needsCount: boolean;
  needsStreak: boolean;
  readonly sumFields: Set<ChallengeNumericField>;
  readonly maxFields: Set<ChallengeNumericField>;
  readonly distinctDimensions: Set<DistinctDimension>;
};

function distinctDimensionOf(
  goal: Extract<ChallengeProgressGoal, { kind: "distinct" }>,
): DistinctDimension {
  if (goal.dimension === "champions" || goal.explicitField === "champion") {
    return "champion";
  }
  return goal.dimension === "roles" || goal.explicitField === "role"
    ? "role"
    : "queue";
}

function collectGoalRequirements(
  goal: ChallengeProgressGoal,
  requirements: GoalRequirements,
): void {
  switch (goal.kind) {
    case "count":
      requirements.needsCount = true;
      return;
    case "consecutive_streak":
      requirements.needsStreak = true;
      return;
    case "sum":
      requirements.sumFields.add(goal.field);
      return;
    case "maximum":
      requirements.maxFields.add(goal.field);
      return;
    case "distinct":
      if (goal.catalog !== null) {
        throw new Error(
          "Challenge distinct catalog must be frozen before evaluation",
        );
      }
      requirements.distinctDimensions.add(distinctDimensionOf(goal));
      return;
    case "all":
    case "any":
      for (const child of goal.goals) {
        collectGoalRequirements(child, requirements);
      }
  }
}

async function materializeEvaluatedChallengeTable(
  session: DuckDBSession,
  compiled: CompiledChallengePredicate,
): Promise<void> {
  const timelineParams: BoundParam[] = [];
  let timelineCte = "";
  let timelineJoin = "";
  if (compiled.timelineSelectors.length > 0) {
    const selectorColumns = compiled.timelineSelectors.map((selector) => {
      timelineParams.push(
        scalarParam(selector.eventType),
        scalarParam(selector.role),
      );
      return `COUNT(DISTINCT CASE WHEN events.event_type = ? AND participants.role = ? THEN events.event_id END)::BIGINT AS ${selector.alias}`;
    });
    timelineCte = `WITH timeline_counts AS (
      SELECT
        events.match_id,
        participants.puuid,
        ${selectorColumns.join(", ")}
      FROM timeline_events AS events
      INNER JOIN timeline_event_participants AS participants
        ON participants.match_id = events.match_id
        AND participants.event_id = events.event_id
      WHERE participants.puuid IS NOT NULL
      GROUP BY events.match_id, participants.puuid
    )`;
    timelineJoin =
      "LEFT JOIN timeline_counts AS tc ON tc.match_id = m.match_id AND tc.puuid = m.puuid";
  }

  await session.run(
    `CREATE OR REPLACE TEMP TABLE _challenge_evaluated AS
     ${timelineCte}
     SELECT
       m.match_id,
       m.puuid,
       m.game_end_at,
       m.game_end_ms,
       m.queue,
       m.champion_id,
       m.role,
       m.placement,
       m.kills,
       m.deaths,
       m.assists,
       m.creep_score,
       m.gold_earned,
       m.vision_score,
       m.champion_damage,
       m.damage_taken,
       m.damage_mitigated,
       m.teammate_healing,
       m.wards_cleared,
       m.objective_damage,
       m.turret_damage,
       m.crowd_control_time,
       m.longest_life,
       m.total_time_dead,
       m.timeline_complete,
       (${compiled.sql}) AS matched
     FROM challenge_matches AS m
     ${timelineJoin}`,
    bindParams(session, [...timelineParams, ...compiled.params]),
  );
}

type EvaluatedSummary = {
  readonly evaluatedMatchCount: number;
  readonly evaluatedThroughMs: number | null;
  readonly missingTimelineEvidence: number;
  readonly matchedCount: number;
  readonly longestStreak: number;
  readonly sums: ReadonlyMap<ChallengeNumericField, number>;
  readonly maximums: ReadonlyMap<ChallengeNumericField, number>;
};

async function queryEvaluatedSummary(
  session: DuckDBSession,
  requirements: GoalRequirements,
  needsTimeline: boolean,
): Promise<EvaluatedSummary> {
  const sumFields = [...requirements.sumFields];
  const maxFields = [...requirements.maxFields];
  const selectParts: string[] = [
    "COUNT(*)::BIGINT AS evaluated_match_count",
    "MAX(game_end_ms)::BIGINT AS evaluated_through_ms",
    needsTimeline
      ? "COUNT(*) FILTER (WHERE NOT timeline_complete)::BIGINT AS missing_timeline_evidence"
      : "0::BIGINT AS missing_timeline_evidence",
  ];
  if (requirements.needsCount) {
    selectParts.push(
      "COUNT(*) FILTER (WHERE matched)::BIGINT AS matched_count",
    );
  }
  for (const field of sumFields) {
    const column = NUMERIC_FIELD_COLUMN[field];
    selectParts.push(
      `COALESCE(SUM(${column}) FILTER (WHERE matched AND ${column} IS NOT NULL), 0)::BIGINT AS sum_${field}`,
    );
  }
  for (const field of maxFields) {
    const column = NUMERIC_FIELD_COLUMN[field];
    selectParts.push(
      `GREATEST(0, COALESCE(MAX(${column}) FILTER (WHERE matched AND ${column} IS NOT NULL), 0))::BIGINT AS max_${field}`,
    );
  }

  let streakCte = "";
  if (requirements.needsStreak) {
    streakCte = `WITH streak_groups AS (
      SELECT
        matched,
        SUM(CASE WHEN matched THEN 0 ELSE 1 END) OVER (
          ORDER BY game_end_at ASC, match_id ASC, puuid ASC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS grp
      FROM _challenge_evaluated
    ),
    streak_lengths AS (
      SELECT COUNT(*)::BIGINT AS streak_len
      FROM streak_groups
      WHERE matched
      GROUP BY grp
    ),
    streak_summary AS (
      SELECT COALESCE(MAX(streak_len), 0)::BIGINT AS longest_streak
      FROM streak_lengths
    )`;
    selectParts.push(
      "(SELECT longest_streak FROM streak_summary)::BIGINT AS longest_streak",
    );
  }

  const rows = await session.run(
    `${streakCte} SELECT ${selectParts.join(", ")} FROM _challenge_evaluated`,
  );
  const rawRow = z.record(z.string(), z.unknown()).parse(rows[0]);

  const sums = new Map<ChallengeNumericField, number>();
  for (const field of sumFields) {
    sums.set(field, LakeIntSchema.parse(rawRow[`sum_${field}`]));
  }
  const maximums = new Map<ChallengeNumericField, number>();
  for (const field of maxFields) {
    maximums.set(field, LakeIntSchema.parse(rawRow[`max_${field}`]));
  }

  return {
    evaluatedMatchCount: LakeIntSchema.parse(rawRow["evaluated_match_count"]),
    evaluatedThroughMs: NullableLakeIntSchema.parse(
      rawRow["evaluated_through_ms"],
    ),
    missingTimelineEvidence: LakeIntSchema.parse(
      rawRow["missing_timeline_evidence"],
    ),
    matchedCount: requirements.needsCount
      ? LakeIntSchema.parse(rawRow["matched_count"])
      : 0,
    longestStreak: requirements.needsStreak
      ? LakeIntSchema.parse(rawRow["longest_streak"])
      : 0,
    sums,
    maximums,
  };
}

async function queryDistinctValues(
  session: DuckDBSession,
  dimensions: ReadonlySet<DistinctDimension>,
): Promise<ReadonlyMap<DistinctDimension, ReadonlySet<string>>> {
  const result = new Map<DistinctDimension, Set<string>>();
  if (dimensions.size === 0) return result;
  for (const dim of dimensions) {
    result.set(dim, new Set());
  }

  const branches: string[] = [];
  if (dimensions.has("champion")) {
    branches.push(
      "SELECT 'champion' AS dim, CAST(champion_id AS VARCHAR) AS val FROM _challenge_evaluated WHERE matched GROUP BY 2",
    );
  }
  if (dimensions.has("role")) {
    branches.push(
      "SELECT 'role' AS dim, role AS val FROM _challenge_evaluated WHERE matched GROUP BY 2",
    );
  }
  if (dimensions.has("queue")) {
    branches.push(
      "SELECT 'queue' AS dim, queue AS val FROM _challenge_evaluated WHERE matched GROUP BY 2",
    );
  }

  const rows = await session.run(branches.join(" UNION ALL "));
  for (const raw of rows) {
    const parsed = DistinctRowSchema.parse(raw);
    result.get(parsed.dim)?.add(parsed.val);
  }
  return result;
}

function buildGoalProgress(
  goal: ChallengeProgressGoal,
  summary: EvaluatedSummary,
  distinctValues: ReadonlyMap<DistinctDimension, ReadonlySet<string>>,
): ChallengeProgress {
  if (goal.kind === "all" || goal.kind === "any") {
    const children = goal.goals.map((child) =>
      buildGoalProgress(child, summary, distinctValues),
    );
    return {
      kind: "boolean",
      operator: goal.kind,
      children,
      completed:
        goal.kind === "all"
          ? children.every((child) => child.completed)
          : children.some((child) => child.completed),
    };
  }
  if (goal.kind === "distinct") {
    const dimension = distinctDimensionOf(goal);
    return buildDistinctGoalProgress(
      goal,
      distinctValues.get(dimension) ?? new Set<string>(),
    );
  }
  const current =
    goal.kind === "count"
      ? summary.matchedCount
      : goal.kind === "consecutive_streak"
        ? summary.longestStreak
        : goal.kind === "sum"
          ? (summary.sums.get(goal.field) ?? 0)
          : (summary.maximums.get(goal.field) ?? 0);
  return {
    kind: "scalar",
    reducer: goal.kind,
    current,
    target: goal.target,
    completed: current >= goal.target,
  };
}

export type DuckDbChallengeEvaluation = {
  readonly progress: ChallengeProgress;
  readonly coverage: ChallengeCoverage;
  readonly evaluatedThroughAt: Date | null;
};

/**
 * Evaluate a `ChallengeContractV1` directly inside an active DuckDB session
 * whose `challenge_matches` (and `timeline_events` / `timeline_event_participants`
 * when timeline events are queried) temp relations are already materialized.
 */
export async function evaluateChallengeContractInSession(
  session: DuckDBSession,
  contract: ChallengeContractV1,
  selectedPeriod: ChallengeCoverage["selectedPeriod"],
): Promise<DuckDbChallengeEvaluation> {
  const parsedContract = ChallengeContractV1Schema.parse(contract);
  const requirements: GoalRequirements = {
    needsCount: false,
    needsStreak: false,
    sumFields: new Set(),
    maxFields: new Set(),
    distinctDimensions: new Set(),
  };
  collectGoalRequirements(parsedContract.progressGoal, requirements);
  const compiled = compileChallengePredicateSql(parsedContract.matchPredicate);

  await materializeEvaluatedChallengeTable(session, compiled);
  const summary = await queryEvaluatedSummary(
    session,
    requirements,
    compiled.needsTimeline,
  );
  const distinctValues = await queryDistinctValues(
    session,
    requirements.distinctDimensions,
  );

  const progress = ChallengeProgressSchema.parse(
    buildGoalProgress(parsedContract.progressGoal, summary, distinctValues),
  );
  const coverage = ChallengeCoverageSchema.parse({
    evaluatedMatchCount: summary.evaluatedMatchCount,
    selectedPeriod,
    missingTimelineEvidence: summary.missingTimelineEvidence,
  });
  return {
    progress,
    coverage,
    evaluatedThroughAt:
      summary.evaluatedThroughMs === null
        ? null
        : new Date(summary.evaluatedThroughMs),
  };
}

/**
 * Evaluate a `ChallengeContractV1` directly against the DuckDB report lake in
 * one connection without paging match evidence rows into PostgreSQL or Node.
 */
export async function evaluateChallengeContractInDuckDb(options: {
  readonly contract: ChallengeContractV1;
  readonly puuids: readonly string[];
  readonly startAt: Date;
  readonly endAt?: Date;
  readonly selectedPeriod: ChallengeCoverage["selectedPeriod"];
  readonly lakeDir?: string;
}): Promise<DuckDbChallengeEvaluation> {
  const contract = ChallengeContractV1Schema.parse(options.contract);
  const needsTimeline = challengeNeedsTimeline(contract.matchPredicate);
  return await withLakeQueryRetry(
    options.lakeDir ?? resolveLakeDir(),
    async (files) =>
      await withDuckDBConnection(async (session) => {
        await createChallengeContractLakeRelations(session, {
          files,
          puuids: options.puuids,
          startAt: options.startAt,
          ...(options.endAt === undefined ? {} : { endAt: options.endAt }),
          includeTimelineEvents: needsTimeline,
        });
        return await evaluateChallengeContractInSession(
          session,
          contract,
          options.selectedPeriod,
        );
      }),
  );
}
