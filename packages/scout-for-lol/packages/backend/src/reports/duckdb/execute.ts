import { DiscordAccountIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { scoutQlSourceCatalog } from "@scout-for-lol/data/model/scoutql/catalog/catalog-columns.ts";
import type {
  ScoutQlGroupSize,
  ScoutQlPlan,
} from "@scout-for-lol/data/model/scoutql/parse/plan.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import {
  compileGroupFactsProjection,
  compileScoutQlPlanQuery,
  type CompiledGroupFactsColumns,
  type PlanQueryInput,
} from "#src/reports/duckdb/compile-plan.ts";
import { rankChangesSource } from "#src/reports/duckdb/lookups/rank-changes-source.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { bindParams } from "#src/reports/duckdb/lake/statement.ts";
import {
  withLakeQueryRetry,
  type LakeFiles,
} from "#src/reports/duckdb/lake.ts";
import {
  loadServerPeople,
  peopleOfAccounts,
} from "#src/reports/server-people.ts";
import type { LakePopulation } from "#src/reports/duckdb/lake/population.ts";
import type { LakeQueryScope } from "#src/reports/duckdb/scope.ts";
import type {
  CompiledOutputColumn,
  CompiledPlanColumns,
} from "#src/reports/duckdb/select-sql.ts";
import {
  groupFactRowSchema,
  LakeScannedRowSchema,
  optionalNumberField,
  optionalStringField,
  outputValueField,
  planRowSchema,
  requireField,
  requireNumberField,
  requireStringField,
  type LakeScalar,
  type PlanRowShape,
} from "#src/reports/duckdb/row-schema.ts";
import {
  aggregateFoldedGroups,
  foldGroupCombinations,
  type GroupFactRow,
} from "#src/reports/group-combinations.ts";
import type {
  PlanAggregateRow,
  PlanAggregationResult,
  PlanOutputEvidence,
  PlanOutputValue,
} from "#src/reports/query/plan-rows.ts";

/**
 * Execute a compiled ScoutQL v2 plan against the report lake.
 *
 * Aggregation, HAVING, ORDER BY and LIMIT all run in SQL — the JS layer no
 * longer derives metrics from a fixed counter table, because MEDIAN, QUANTILE
 * and COUNT(DISTINCT) cannot be computed from pre-summed counters at all. The
 * one exception is `player_groups`, whose unit (a k-subset of the tracked
 * players in one game) is not a relation DuckDB can group by; that path reads
 * raw participant facts and folds them in JS.
 */

export type PlanExecutionInput = {
  plan: ScoutQlPlan;
  scope: LakeQueryScope;
  range: { start: Date; end: Date };
  /** Effective row budget, already policy-capped by the caller. */
  limit: number;
  /** Resolved `player('…')` PUUIDs, by playerRefs index. */
  playerPuuids?: Map<number, string[]> | undefined;
  /** Guild-only pre-resolved player scoping (competition path). */
  playerIds?: number[] | undefined;
  /** Stops an Explore query when the caller stops or times out the turn. */
  abortSignal?: AbortSignal | undefined;
  lakeDir?: string | undefined;
  /** Reads rank records when the plan names `lp_change`. */
  prisma?: ExtendedPrismaClient | undefined;
  /** `all` adds the participant crawl to a global query; see planPopulation. */
  population?: LakePopulation | undefined;
};

const EMPTY_RESULT: PlanAggregationResult = { rows: [], rowsScanned: 0 };

async function queryInput(
  input: PlanExecutionInput,
  files: LakeFiles,
): Promise<PlanQueryInput> {
  // Merged before compiling: the merge is transitive, so it runs in code.
  const { scope } = input;
  const serverPeople =
    scope.kind === "servers"
      ? await loadServerPeople(
          files.accountsParquet,
          scope.serverIds,
          input.abortSignal,
        )
      : scope.kind === "accounts"
        ? peopleOfAccounts(scope.accounts)
        : undefined;
  return {
    plan: input.plan,
    scope: input.scope,
    files,
    serverPeople,
    rankChanges: await rankChangesSource({ ...input, files, serverPeople }),
    range: input.range,
    limit: input.limit,
    playerPuuids: input.playerPuuids,
    ...(input.playerIds === undefined ? {} : { playerIds: input.playerIds }),
    population: input.population,
  };
}

export async function runPlanAggregation(
  input: PlanExecutionInput,
): Promise<PlanAggregationResult> {
  return await withLakeQueryRetry(
    input.lakeDir ?? resolveLakeDir(),
    async (files) => await runPlanAggregationWithFiles(input, files),
  );
}

async function runPlanAggregationWithFiles(
  input: PlanExecutionInput,
  files: LakeFiles,
): Promise<PlanAggregationResult> {
  if (input.plan.source === "player_groups") {
    return await runGroupAggregation(input, files);
  }
  const compiled = compileScoutQlPlanQuery(await queryInput(input, files));
  if (compiled === undefined) {
    // Fresh install / empty lake / no competition participants: the answer is
    // structurally empty, exactly as "no facts yet".
    return EMPTY_RESULT;
  }
  const RowSchema = planRowSchema(compiled.columns);
  return await withDuckDBConnection(
    async (session) => {
      const rawRows = await session.run(
        compiled.aggregateSql,
        bindParams(session, compiled.aggregateParams),
      );
      const scannedRows = await session.run(
        compiled.scannedSql,
        bindParams(session, compiled.scannedParams),
      );
      return {
        rows: rawRows.map((row) =>
          planRowFrom(RowSchema.parse(row), compiled.columns, input.scope),
        ),
        rowsScanned: scannedCount(scannedRows[0]),
      };
    },
    input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal },
  );
}

function scannedCount(row: unknown): number {
  const scanned = LakeScannedRowSchema.parse(row).scanned;
  if (typeof scanned !== "number") {
    throw new TypeError("Scanned-row count is not numeric.");
  }
  return scanned;
}

function planRowFrom(
  row: PlanRowShape,
  columns: CompiledPlanColumns,
  scope: LakeQueryScope,
): PlanAggregateRow {
  return {
    label: requireStringField(row, columns.label),
    // An accounts scope's ids mean nothing outside its own query.
    playerId:
      scope.kind === "accounts"
        ? null
        : optionalNumberField(row, columns.playerId),
    discordId: DiscordAccountIdSchema.nullable().parse(
      optionalStringField(row, columns.discordId),
    ),
    keys: columns.groupingKeys.map((key) => requireField(row, key)),
    groupMembers: null,
    outputs: columns.outputs.map((output) => outputValueFrom(row, output)),
  };
}

function outputValueFrom(
  row: PlanRowShape,
  output: CompiledOutputColumn,
): PlanOutputValue {
  return {
    name: output.name,
    value: outputValueField(row, output.alias),
    evidence: evidenceFrom(row, output.evidence),
  };
}

function evidenceFrom(
  row: PlanRowShape,
  evidence: CompiledOutputColumn["evidence"],
): PlanOutputEvidence {
  if (evidence.kind === "rate") {
    return {
      kind: "rate",
      successes: requireNumberField(row, evidence.successes),
      trials: requireNumberField(row, evidence.trials),
    };
  }
  if (evidence.kind === "ratio") {
    return {
      kind: "ratio",
      numerator: requireNumberField(row, evidence.numerator),
      denominator: requireNumberField(row, evidence.denominator),
    };
  }
  return {
    kind: "sample",
    sampleCount: requireNumberField(row, evidence.sampleCount),
  };
}

// ── player_groups ────────────────────────────────────────────────────────────

/**
 * The columns a teammate group carries unchanged rather than summing. They are
 * exactly the catalog's WHERE-able columns for this source: game- and
 * team-level facts, identical for every member of one group unit.
 */
export function groupGameLevelColumns(): ReadonlySet<string> {
  const catalog = scoutQlSourceCatalog("player_groups");
  if (catalog === undefined) {
    throw new Error("unreachable: player_groups has no source catalog");
  }
  const names = new Set<string>();
  for (const column of catalog.columns.values()) {
    if (column.contexts.where) {
      names.add(column.name);
    }
  }
  return names;
}

function requireGroupSize(plan: ScoutQlPlan): ScoutQlGroupSize {
  const grouping = plan.groupings[0];
  if (grouping?.kind !== "group" || plan.groupings.length !== 1) {
    throw new Error("player_groups reports must GROUP BY group(...).");
  }
  return grouping.size;
}

async function runGroupAggregation(
  input: PlanExecutionInput,
  files: LakeFiles,
): Promise<PlanAggregationResult> {
  const size = requireGroupSize(input.plan);
  const projection = compileGroupFactsProjection(
    await queryInput(input, files),
  );
  if (projection === undefined) {
    return EMPTY_RESULT;
  }
  const RowSchema = groupFactRowSchema(projection.columns);
  const gameLevelColumns = groupGameLevelColumns();
  return await withDuckDBConnection(
    async (session) => {
      const rawRows = await session.run(
        projection.factsSql,
        bindParams(session, projection.factsParams),
      );
      const scannedRows = await session.run(
        projection.scannedSql,
        bindParams(session, projection.scannedParams),
      );
      const facts = rawRows.map((row) =>
        groupFactFrom(RowSchema.parse(row), projection.columns),
      );
      const groups = foldGroupCombinations({ facts, size, gameLevelColumns });
      return {
        rows: aggregateFoldedGroups({
          plan: input.plan,
          groups,
          gameLevelColumns,
          limit: input.limit,
        }),
        rowsScanned: scannedCount(scannedRows[0]),
      };
    },
    input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal },
  );
}

function groupFactFrom(
  row: PlanRowShape,
  columns: CompiledGroupFactsColumns,
): GroupFactRow {
  const values = new Map<string, LakeScalar>(
    columns.raw.map((name: string) => [name, requireField(row, name)]),
  );
  return {
    playerId: requireNumberField(row, columns.playerId),
    playerAlias: requireStringField(row, columns.playerAlias),
    matchId: RiotMatchIdSchema.parse(requireStringField(row, columns.matchId)),
    teamId: requireNumberField(row, columns.teamId),
    playerSubteamId: optionalNumberField(row, columns.playerSubteamId),
    values,
  };
}
