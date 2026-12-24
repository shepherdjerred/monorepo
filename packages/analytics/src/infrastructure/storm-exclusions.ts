import type { RetentionInput, Stage } from "#shared/contract.ts";

/**
 * The one shared exclusion for The Storm product rollups (SJ-301): the
 * server owner `XiguaJerred`. The game emits Minecraft analytics with
 * `distinct_id = "the-storm:<stage>:player:<uuid>"`, and the waking-hours
 * virtual host presence shares this same account UUID, so matching the
 * UUID suffix removes both the real account and the virtual entry.
 * Mirrors `OWNER_PLAYER_UUID` in storm-stats `hygiene.ts`; the two
 * services share no code, so the value is duplicated deliberately and
 * must change in both places.
 */
export const STORM_OWNER_PLAYER_UUID = "455dad50-64e1-45ce-a45e-550b90c1d7b0";

export function isExcludedStormDistinctId(distinctId: string): boolean {
  return distinctId.endsWith(`:player:${STORM_OWNER_PLAYER_UUID}`);
}

/** SQL predicate fragment matching the shared exclusion on `resolved_events`. */
export const STORM_OWNER_DISTINCT_ID_SQL = `"distinct_id" NOT LIKE '%:player:${STORM_OWNER_PLAYER_UUID}'`;

/** Weekly new-player retention for the storm-product dashboard, with the shared exclusion applied. */
export function stormRetentionInput(
  days: number,
  stage: Stage,
): RetentionInput {
  return {
    days,
    siteKey: "ts-mc",
    source: "minecraft",
    stage,
    cohortEvent: "storm_session_started",
    returnEvent: null,
    period: "week",
    periods: 4,
    timezone: "America/Los_Angeles",
    firstSeenOnly: true,
    excludeIncompleteFollowingPeriod: true,
    filters: [
      {
        key: "distinct_id",
        operator: "neq",
        value: `the-storm:${stage}:player:${STORM_OWNER_PLAYER_UUID}`,
      },
    ],
  };
}
