import type { Database } from "bun:sqlite";
import type { OverviewNowResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  countedPlayers,
  namedPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import {
  RECORDS_BEGAN_DAY,
  playedSinceRecordsBegan,
} from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import {
  SERVER_SNAPSHOT_STALE_MS,
  loadServerState,
} from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { loadLatestServerHealthSummary } from "@shepherdjerred/storm-stats/server/queries/server-health.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";

/** Ticks a second the server keeps when nothing slows it, out of 20. */
const SMOOTH_TPS = 18;
const SLOW_TPS = 15;

function statusOf(tps: number): OverviewNowResponse["status"] {
  if (tps >= SMOOTH_TPS) return "smooth";
  return tps >= SLOW_TPS ? "slow" : "struggling";
}

/** Past this the list is old, so nobody knows who is on. */
function reported(capturedAt: string | null, now: Date): boolean {
  return (
    capturedAt !== null &&
    now.getTime() - Date.parse(capturedAt) <= SERVER_SNAPSHOT_STALE_MS
  );
}

/** Who is online and how the server is doing. */
export function loadOverviewNow(db: Database, now: Date): OverviewNowResponse {
  const nowIso = now.toISOString();
  const { row: state, onlinePlayers } = loadServerState(db, nowIso);
  const skinHashOf = loadSkinHashLookup(db);
  const health = loadLatestServerHealthSummary(db, nowIso);
  const played = db
    .query<{ uuid: string }, []>(
      `SELECT uuid FROM players WHERE ${playedSinceRecordsBegan("players.uuid")}`,
    )
    .all();
  return {
    online: reported(state.snapshot_captured_at, now)
      ? namedPlayers(onlinePlayers).map((player) => ({
          uuid: player.uuid,
          name: player.name,
          skinHash: skinHashOf(player.uuid),
          world: player.world,
          mode: player.mode,
          away: player.afk,
          pingMs: player.pingMs,
          minutes: Math.max(
            0,
            Math.floor(
              (now.getTime() - Date.parse(player.sessionStartedAt)) / 60_000,
            ),
          ),
        }))
      : null,
    maxPlayers: state.max_players,
    status: health === null ? null : statusOf(health.tps1m),
    peak:
      state.peak_online_at === null || state.peak_online_all_time === 0
        ? null
        : {
            players: state.peak_online_all_time,
            day: toPacificDay(state.peak_online_at),
          },
    players: countedPlayers(played).length,
    recordsBegan: RECORDS_BEGAN_DAY,
  };
}
