import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  HIGH_LATENCY_MS,
  type ConnectionHistory,
  type ServerHealthDetail,
} from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import { MIN_PEOPLE_FOR_PLACES } from "@shepherdjerred/storm-stats/shared/next/shown-places.ts";

/** A reading as `viewer` may see it, with `online` players at that moment. */
export function visibleDetail(
  detail: ServerHealthDetail,
  online: number,
  viewer: ViewerRole,
): ServerHealthDetail {
  if (viewer === "staff" || online >= MIN_PEOPLE_FOR_PLACES) return detail;
  const { activeRwfMatches: _rwf, activeArenaRuns: _arena, ...rest } = detail;
  // No world's row at all: its chunks or mobs would say where a player is.
  return { ...rest, worlds: [] };
}

/** With fewer players measured, a ping figure is one player's own. */
const MIN_PEOPLE_FOR_PING = 2;

function pingShown(measured: number, viewer: ViewerRole): boolean {
  return viewer === "staff" || measured >= MIN_PEOPLE_FOR_PING;
}

type SessionPing = {
  readonly player: string;
  readonly ping: number | null;
  readonly peak: number | null;
};

/** The ping figures of the visits before a reading, each session counted once. */
export function samplePings(
  sessions: readonly SessionPing[],
  viewer: ViewerRole,
) {
  // Ordered by ping, so a percentile is the nearest rank.
  const measured = sessions.flatMap(({ player, ping }) =>
    ping === null ? [] : [{ player, ping }],
  );
  const shown = pingShown(new Set(measured.map((m) => m.player)).size, viewer);
  const pings = shown ? measured.map(({ ping }) => ping) : [];
  function percentile(p: number) {
    const nearestRank = pings[Math.ceil(p * pings.length) - 1];
    return nearestRank === undefined ? null : Math.round(nearestRank);
  }
  return {
    measuredSessions: measured.length,
    highLatencySessions: shown
      ? pings.filter((ms) => ms >= HIGH_LATENCY_MS).length
      : null,
    pingP50: percentile(0.5),
    pingP95: percentile(0.95),
    pingP99: percentile(0.99),
    pingMax: (shown ? sessions : []).reduce<number | null>(
      (max, { peak }) => (peak === null ? max : Math.max(max ?? 0, peak)),
      null,
    ),
  };
}

export function visibleConnections(
  history: ConnectionHistory,
  viewer: ViewerRole,
): ConnectionHistory {
  return {
    ...history,
    buckets: history.buckets.map((bucket) =>
      pingShown(bucket.measuredPlayers, viewer)
        ? bucket
        : { ...bucket, pingP50: null, pingP95: null, pingMax: null },
    ),
  };
}
