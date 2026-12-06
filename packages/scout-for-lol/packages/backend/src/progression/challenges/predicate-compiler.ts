import {
  challengeNeedsPlacement,
  challengeNeedsTimeline,
  type ChallengeComparisonOperator,
  type ChallengeMatchPredicate,
  type ChallengeNumericField,
  type TimelineEventParticipantRoleSchema,
} from "@scout-for-lol/data";
import {
  listParam,
  scalarParam,
  type BoundParam,
} from "#src/reports/duckdb/lake.ts";
import type { z } from "zod";

type TimelineEventParticipantRole = z.infer<
  typeof TimelineEventParticipantRoleSchema
>;

export const COMPARISON_OPERATOR_SQL: Record<
  ChallengeComparisonOperator,
  string
> = {
  eq: "=",
  neq: "<>",
  gte: ">=",
  lte: "<=",
  gt: ">",
  lt: "<",
};

export const NUMERIC_FIELD_COLUMN: Record<ChallengeNumericField, string> = {
  kills: "kills",
  deaths: "deaths",
  assists: "assists",
  creep_score: "creep_score",
  gold_earned: "gold_earned",
  vision_score: "vision_score",
  champion_damage: "champion_damage",
  damage_taken: "damage_taken",
  damage_mitigated: "damage_mitigated",
  teammate_healing: "teammate_healing",
  wards_cleared: "wards_cleared",
  objective_damage: "objective_damage",
  turret_damage: "turret_damage",
  crowd_control_time: "crowd_control_time",
  longest_life: "longest_life",
  total_time_dead: "total_time_dead",
  placement: "placement",
};

export type CompiledTimelineSelector = {
  readonly alias: string;
  readonly eventType: string;
  readonly role: TimelineEventParticipantRole;
};

export type CompiledChallengePredicate = {
  readonly sql: string;
  readonly params: readonly BoundParam[];
  readonly timelineSelectors: readonly CompiledTimelineSelector[];
  readonly needsTimeline: boolean;
};

type PredicateCompilerState = {
  readonly params: BoundParam[];
  readonly timelineSelectors: CompiledTimelineSelector[];
  readonly timelineSelectorByKey: Map<string, string>;
};

function registerTimelineSelector(
  state: PredicateCompilerState,
  eventType: string,
  role: TimelineEventParticipantRole,
): string {
  const key = `${eventType}\0${role}`;
  const existing = state.timelineSelectorByKey.get(key);
  if (existing !== undefined) return existing;
  const alias = `te_${state.timelineSelectors.length.toString()}`;
  state.timelineSelectors.push({ alias, eventType, role });
  state.timelineSelectorByKey.set(key, alias);
  return alias;
}

function compilePredicateNode(
  predicate: ChallengeMatchPredicate,
  state: PredicateCompilerState,
): string {
  switch (predicate.kind) {
    case "result":
      return predicate.result === "win" ? "(m.win = TRUE)" : "(m.win = FALSE)";
    case "queue_in":
      state.params.push(listParam([...predicate.queues]));
      return "(m.queue IN (SELECT unnest(?)))";
    case "champion_in":
      state.params.push(listParam([...predicate.championIds]));
      return "(m.champion_id IN (SELECT unnest(?)))";
    case "role_in":
      state.params.push(listParam([...predicate.roles]));
      return "(m.role IN (SELECT unnest(?)))";
    case "numeric": {
      const column = NUMERIC_FIELD_COLUMN[predicate.field];
      const op = COMPARISON_OPERATOR_SQL[predicate.operator];
      state.params.push(scalarParam(predicate.threshold));
      return `(m.${column} IS NOT NULL AND m.${column} ${op} ?)`;
    }
    case "timeline_event_count": {
      const alias = registerTimelineSelector(
        state,
        predicate.eventType,
        predicate.role,
      );
      const op = COMPARISON_OPERATOR_SQL[predicate.operator];
      state.params.push(scalarParam(predicate.threshold));
      return `(COALESCE(tc.${alias}, 0) ${op} ?)`;
    }
    case "all": {
      const parts = predicate.predicates.map((child) =>
        compilePredicateNode(child, state),
      );
      return `(${parts.join(" AND ")})`;
    }
    case "any": {
      const parts = predicate.predicates.map((child) =>
        compilePredicateNode(child, state),
      );
      return `(${parts.join(" OR ")})`;
    }
    case "not": {
      const childSql = compilePredicateNode(predicate.predicate, state);
      return challengeNeedsPlacement(predicate.predicate)
        ? `(m.placement IS NOT NULL AND NOT (${childSql}))`
        : `(NOT (${childSql}))`;
    }
  }
}

/**
 * Compile a `ChallengeMatchPredicate` tree into a fully parameterized DuckDB
 * boolean SQL expression with exact parity to `evaluateChallengePredicate`.
 */
export function compileChallengePredicateSql(
  predicate: ChallengeMatchPredicate,
): CompiledChallengePredicate {
  const state: PredicateCompilerState = {
    params: [],
    timelineSelectors: [],
    timelineSelectorByKey: new Map(),
  };
  const bodySql = compilePredicateNode(predicate, state);
  const needsTimeline = challengeNeedsTimeline(predicate);
  return {
    sql: needsTimeline ? `(m.timeline_complete AND (${bodySql}))` : bodySql,
    params: state.params,
    timelineSelectors: state.timelineSelectors,
    needsTimeline,
  };
}
