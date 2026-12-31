/** A player's personal records: the ones today's data supports. */
import type { Database } from "bun:sqlite";
import type { PlayerPageOverview } from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";

export const LONGEST_SESSION_SQL = `SELECT started_at, connected_ms
  FROM sessions WHERE player_uuid = ?1 AND ${sinceStatsStart("started_at")}
  ORDER BY connected_ms DESC, started_at LIMIT 1`;

/** By the hour, which a Pacific day always divides into whole. */
// The `+` keeps the lookup on this player's kills, not every mob kill.
export const MOB_HOURS_SQL = `SELECT MIN(occurred_at) AS at, COUNT(*) AS kills
  FROM combat_events
  WHERE killer_uuid = ?1 AND +combat_kind = 'pve_kill'
    AND ${sinceStatsStart("occurred_at")}
  GROUP BY substr(occurred_at, 1, 13)`;

type Best = PlayerPageOverview["records"][number];

function best(
  kind: Best["kind"],
  days: readonly (readonly [day: string, value: number])[],
): Best[] {
  const [top] = days
    .filter(([, value]) => value > 0)
    .toSorted((left, right) => right[1] - left[1]);
  return top === undefined ? [] : [{ kind, day: top[0], value: top[1] }];
}

export function records(
  db: Database,
  uuid: string,
  days: PlayerPageOverview["days"],
): Best[] {
  const session = db
    .query<{ started_at: string; connected_ms: number }, [string]>(
      LONGEST_SESSION_SQL,
    )
    .get(uuid);
  const mobs = new Map<string, number>();
  for (const { at, kills } of db
    .query<{ at: string; kills: number }, [string]>(MOB_HOURS_SQL)
    .all(uuid)) {
    const day = toPacificDay(at);
    mobs.set(day, (mobs.get(day) ?? 0) + kills);
  }
  return [
    ...best(
      "longestDay",
      days.map(({ day, hours }) => [day, Math.round(hours * 3_600_000)]),
    ),
    ...best(
      "longestSession",
      session === null
        ? []
        : [[toPacificDay(session.started_at), session.connected_ms]],
    ),
    ...best("mostMobsDay", [...mobs]),
  ];
}
