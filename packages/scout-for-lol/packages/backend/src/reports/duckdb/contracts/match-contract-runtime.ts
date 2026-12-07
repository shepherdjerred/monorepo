import {
  restrictEffectMatchRelation,
  restrictEffectTimelineRelation,
} from "#src/evidence/lake-eligibility.ts";
import { duckDbEmptySelect } from "#src/report-lake/schema.ts";
import type { DuckDBSession } from "#src/reports/duckdb/instance.ts";
import { bindParams } from "#src/reports/duckdb/lake/statement.ts";
import {
  buildMatchesSource,
  buildTimelineCoverageSource,
  buildTimelineEventParticipantsSource,
  buildTimelineEventsSource,
  buildTimelineParticipantFramesSource,
  listParam,
  scalarParam,
  type BoundParam,
  type LakeFiles,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";
import {
  MATCH_LAKE_COLUMNS,
  TIMELINE_COVERAGE_LAKE_COLUMNS,
  TIMELINE_EVENT_LAKE_COLUMNS,
  TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
  TIMELINE_PARTICIPANT_FRAME_LAKE_COLUMNS,
  type DuckDbColumnType,
} from "@scout-for-lol/data";
import { z } from "zod";

const CountRowSchema = z.strictObject({
  count: z.union([z.bigint(), z.number()]).transform(Number),
});

export type AdmittedMatchWindowTable =
  | "_dare_match_window"
  | "matches_for_progression";

export type TimelineRelationSelection = {
  readonly coverage?: boolean;
  readonly events?: boolean;
  readonly eventParticipants?: boolean;
  readonly participantFrames?: boolean;
};

export const CHALLENGE_MATCH_RELATION_COLUMNS: Record<
  string,
  DuckDbColumnType
> = {
  match_id: "VARCHAR",
  puuid: "VARCHAR",
  game_end_at: "TIMESTAMP",
  game_end_ms: "BIGINT",
  queue: "VARCHAR",
  champion_id: "INTEGER",
  role: "VARCHAR",
  win: "BOOLEAN",
  placement: "INTEGER",
  kills: "INTEGER",
  deaths: "INTEGER",
  assists: "INTEGER",
  creep_score: "INTEGER",
  gold_earned: "INTEGER",
  vision_score: "INTEGER",
  champion_damage: "INTEGER",
  damage_taken: "INTEGER",
  damage_mitigated: "INTEGER",
  teammate_healing: "INTEGER",
  wards_cleared: "INTEGER",
  objective_damage: "INTEGER",
  turret_damage: "INTEGER",
  crowd_control_time: "INTEGER",
  longest_life: "INTEGER",
  total_time_dead: "INTEGER",
  timeline_complete: "BOOLEAN",
};

/**
 * Materialize a DuckDB temp table from a lake SQL fragment, falling back to a
 * typed empty relation when no files exist yet.
 */
export async function materializeContractRelation(
  session: DuckDBSession,
  table: string,
  source: SqlFragment | undefined,
  columns: Record<string, DuckDbColumnType>,
): Promise<void> {
  const body = source?.sql ?? duckDbEmptySelect(columns);
  await session.run(
    `CREATE TEMP TABLE ${table} AS ${body}`,
    source === undefined ? [] : bindParams(session, source.params),
  );
}

/**
 * Materialize an admitted match-participant window temp table, enforcing
 * evidence admission BEFORE any contract filtering, caps, ordering, or SQL
 * aggregation.
 */
export async function materializeAdmittedMatchWindow(
  session: DuckDBSession,
  options: {
    readonly files: LakeFiles;
    readonly table: AdmittedMatchWindowTable;
    readonly predicate: SqlFragment;
    readonly columns?: Record<string, DuckDbColumnType>;
  },
): Promise<void> {
  await materializeContractRelation(
    session,
    options.table,
    buildMatchesSource(options.files, options.predicate),
    options.columns ?? MATCH_LAKE_COLUMNS,
  );
  await restrictEffectMatchRelation(session, options.table);
}

/**
 * Materialize the requested admitted timeline temp tables (`timeline_coverage`,
 * `timeline_events`, `timeline_event_participants`,
 * `timeline_participant_frames`) and restrict every one through the shared
 * timeline admission gate.
 */
export async function materializeAdmittedTimelineRelations(
  session: DuckDBSession,
  options: {
    readonly files: LakeFiles;
    readonly matchFilter: SqlFragment;
    readonly eventParticipantsFilter?: SqlFragment;
    readonly tables: TimelineRelationSelection;
  },
): Promise<void> {
  if (options.tables.events === true) {
    await materializeContractRelation(
      session,
      "timeline_events",
      buildTimelineEventsSource(options.files, options.matchFilter),
      TIMELINE_EVENT_LAKE_COLUMNS,
    );
    await restrictEffectTimelineRelation(session, "timeline_events");
  }
  if (options.tables.eventParticipants === true) {
    await materializeContractRelation(
      session,
      "timeline_event_participants",
      buildTimelineEventParticipantsSource(
        options.files,
        options.eventParticipantsFilter ?? options.matchFilter,
      ),
      TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
    );
    await restrictEffectTimelineRelation(
      session,
      "timeline_event_participants",
    );
  }
  if (options.tables.participantFrames === true) {
    await materializeContractRelation(
      session,
      "timeline_participant_frames",
      buildTimelineParticipantFramesSource(options.files, options.matchFilter),
      TIMELINE_PARTICIPANT_FRAME_LAKE_COLUMNS,
    );
    await restrictEffectTimelineRelation(
      session,
      "timeline_participant_frames",
    );
  }
  if (options.tables.coverage === true) {
    await materializeContractRelation(
      session,
      "timeline_coverage",
      buildTimelineCoverageSource(options.files, options.matchFilter),
      TIMELINE_COVERAGE_LAKE_COLUMNS,
    );
    await restrictEffectTimelineRelation(session, "timeline_coverage");
  }
}

/**
 * Create the canonical `matches` temp view over a match-participant temp table.
 */
export async function createContractMatchesView(
  session: DuckDBSession,
  sourceTable: "match_participants" | "matches_for_progression",
): Promise<void> {
  await session.run(
    `CREATE TEMP VIEW matches AS SELECT DISTINCT match_id, game_id, platform_id, month, game_creation_at, game_start_at, game_end_at, game_duration_seconds, queue_id, queue, game_mode, game_type, game_version, end_of_game_result, map_id FROM ${sourceTable}`,
  );
}

async function assertValidTimelineCoverage(
  session: DuckDBSession,
): Promise<void> {
  const rows = await session.run(
    `SELECT COUNT(*)::BIGINT AS count
     FROM _challenge_eligible_matches AS m
     INNER JOIN timeline_coverage AS c ON c.match_id = m.match_id
     WHERE c.coverage_state IS NULL`,
  );
  const malformedCount = CountRowSchema.parse(rows[0]).count;
  if (malformedCount > 0) {
    throw new Error(
      `Malformed timeline_coverage row with NULL coverage_state (${malformedCount.toString()} rows affect timeline_complete)`,
    );
  }
}

/**
 * Materialize the admitted, eligibility-filtered `challenge_matches` relation
 * (plus `timeline_coverage`, and `timeline_events`/`timeline_event_participants`
 * when the contract inspects timeline events) in a single DuckDB session.
 */
export async function createChallengeContractLakeRelations(
  session: DuckDBSession,
  options: {
    readonly files: LakeFiles;
    readonly puuids: readonly string[];
    readonly startAt: Date;
    readonly endAt?: Date;
    readonly includeTimelineEvents: boolean;
  },
): Promise<void> {
  if (options.puuids.length === 0) {
    await materializeContractRelation(
      session,
      "challenge_matches",
      undefined,
      CHALLENGE_MATCH_RELATION_COLUMNS,
    );
    if (options.includeTimelineEvents) {
      await materializeContractRelation(
        session,
        "timeline_events",
        undefined,
        TIMELINE_EVENT_LAKE_COLUMNS,
      );
      await materializeContractRelation(
        session,
        "timeline_event_participants",
        undefined,
        TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
      );
    }
    return;
  }

  const endClause =
    options.endAt === undefined ? "" : " AND epoch_ms(game_end_at) <= ?";
  const params: BoundParam[] = [
    listParam([...options.puuids]),
    scalarParam(options.startAt.getTime()),
    ...(options.endAt === undefined
      ? []
      : [scalarParam(options.endAt.getTime())]),
  ];
  await materializeAdmittedMatchWindow(session, {
    files: options.files,
    table: "matches_for_progression",
    predicate: {
      sql: `puuid IN (SELECT unnest(?)) AND queue IS NOT NULL AND epoch_ms(game_end_at) >= ?${endClause}`,
      params,
    },
  });

  await session.run(
    `CREATE TEMP TABLE _challenge_eligible_matches AS
     SELECT *
     FROM matches_for_progression
     WHERE end_of_game_result = 'GameComplete'
       AND NOT COALESCE(early_surrendered, FALSE)
       AND game_duration_seconds >= 300`,
  );

  const matchFilter: SqlFragment = {
    sql: "match_id IN (SELECT DISTINCT match_id FROM _challenge_eligible_matches)",
    params: [],
  };
  await materializeAdmittedTimelineRelations(session, {
    files: options.files,
    matchFilter,
    eventParticipantsFilter: {
      sql: "match_id IN (SELECT DISTINCT match_id FROM _challenge_eligible_matches) AND puuid IN (SELECT unnest(?))",
      params: [listParam([...options.puuids])],
    },
    tables: {
      coverage: true,
      events: options.includeTimelineEvents,
      eventParticipants: options.includeTimelineEvents,
    },
  });

  await assertValidTimelineCoverage(session);

  await session.run(
    `CREATE TEMP TABLE challenge_matches AS
     SELECT
       m.match_id,
       m.puuid,
       m.game_end_at,
       epoch_ms(m.game_end_at)::BIGINT AS game_end_ms,
       m.queue,
       m.champion_id,
       CASE WHEN COALESCE(length(m.team_position), 0) = 0 THEN 'UNKNOWN' ELSE m.team_position END AS role,
       m.win,
       CASE
         WHEN m.queue = 'arena'
         THEN COALESCE(NULLIF(m.subteam_placement, 0), NULLIF(m.placement, 0))
         ELSE NULL
       END AS placement,
       m.kills,
       m.deaths,
       m.assists,
       m.creep_score,
       m.gold_earned,
       m.vision_score,
       m.total_damage_dealt_to_champions AS champion_damage,
       m.total_damage_taken AS damage_taken,
       m.damage_self_mitigated AS damage_mitigated,
       m.total_heals_on_teammates AS teammate_healing,
       m.wards_killed AS wards_cleared,
       m.damage_dealt_to_objectives AS objective_damage,
       m.damage_dealt_to_turrets AS turret_damage,
       m.time_ccing_others AS crowd_control_time,
       m.longest_time_spent_living AS longest_life,
       m.total_time_spent_dead AS total_time_dead,
       CASE WHEN c.match_id IS NULL THEN FALSE ELSE c.coverage_state = 'complete' END AS timeline_complete
     FROM _challenge_eligible_matches AS m
     LEFT JOIN timeline_coverage AS c ON c.match_id = m.match_id`,
  );
}
