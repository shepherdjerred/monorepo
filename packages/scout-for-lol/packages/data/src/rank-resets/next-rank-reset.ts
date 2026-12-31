import type {
  RankReset,
  ResetServer,
  ServerResetWindow,
} from "#src/rank-resets/server-reset.ts";
import { getAllSeasons } from "#src/seasons.ts";

/** Riot's yearly reset of everyone's rank, for the servers asked about. */
export type NextRankReset = {
  /** When ranked closes on the first of the servers, and on the last. */
  closesFrom: Date;
  closesBy: Date;
  /**
   * When ranked is open again on all of the servers, or `null` while Riot has
   * not said.
   */
  opensAt: Date | null;
  /** The last day of the old ladder on every server's calendar: `January 6`. */
  lastDay: string;
  /** The day ranks start over: `January 7`. */
  resetDay: string;
};

function resetsOldestFirst(): RankReset[] {
  return getAllSeasons()
    .flatMap(({ rankReset }) => rankReset ?? [])
    .toReversed();
}

/** `January 7` for `2027-01-07T12:00`, whatever zone this runs in. */
function dayOf(local: string): string {
  return new Date(`${local}:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function windowsFor(
  reset: RankReset,
  regions: readonly ResetServer[],
): ServerResetWindow[] {
  if (regions.length === 0) return [...reset.servers.values()];
  return regions.flatMap((region) => reset.servers.get(region) ?? []);
}

/**
 * The first yearly rank reset that begins after a moment, for accounts on these
 * servers. With no regions, for every server Riot runs. `null` when Scout knows
 * of none, which is usual until Riot announces the next one late in the year.
 *
 * A reset of only Master and above is not one of these: it stops the players it
 * touches, not everyone. See {@link serverRankResets}.
 */
export function nextRankReset(
  regions: readonly ResetServer[],
  after: Date,
): NextRankReset | null {
  for (const reset of resetsOldestFirst()) {
    if (reset.whose !== "everyone") continue;
    const windows = windowsFor(reset, regions);
    const closes = windows.map(({ from }) => from.getTime());
    const closesFrom = new Date(Math.min(...closes));
    if (closesFrom <= after) continue;
    const opens = Math.max(...windows.map(({ until }) => until.getTime()));
    return {
      closesFrom,
      closesBy: new Date(Math.max(...closes)),
      opensAt: reset.opensAnnounced ? new Date(opens) : null,
      lastDay: dayOf(reset.closes),
      resetDay: dayOf(reset.opens),
    };
  }
  return null;
}

/**
 * The reset that ends a climb before its planned end, if one does. A climb that
 * starts once the first of its servers has closed belongs to the new ladder.
 */
export function rankResetDuringClimb(
  climb: { startDate: Date; endDate: Date },
  regions: readonly ResetServer[] = [],
): NextRankReset | null {
  const reset = nextRankReset(regions, climb.startDate);
  return reset !== null && reset.closesFrom < climb.endDate ? reset : null;
}

/** What to say while someone sets up a climb that a reset will end early. */
export function climbResetNotice(climb: {
  startDate: Date;
  endDate: Date;
}): string | null {
  const reset = rankResetDuringClimb(climb);
  return reset === null
    ? null
    : `Ranks reset around ${reset.lastDay}. This climb ends then.`;
}

/**
 * When a climb begins to count on one server, if it started while Riot was
 * changing its servers over; `null` when it started with all of them open. It
 * is then a climb on the new ladder, even for a server still to close.
 */
export function climbCountsFrom(
  startDate: Date,
  regions: readonly ResetServer[],
  region: ResetServer,
): Date | null {
  for (const reset of resetsOldestFirst()) {
    if (reset.whose !== "everyone") continue;
    const windows = windowsFor(reset, regions);
    if (
      windows.some(({ from }) => from <= startDate) &&
      windows.some(({ until }) => startDate < until)
    ) {
      return reset.servers.get(region)?.until ?? null;
    }
  }
  return null;
}

/** One server's own reset, of everyone or of only Master and above. */
export type ServerRankReset = ServerResetWindow & {
  whose: RankReset["whose"];
  resetDay: string;
};

/** The resets on one server that begin between two moments, oldest first. */
export function serverRankResets(
  region: ResetServer,
  from: Date,
  to: Date,
): ServerRankReset[] {
  return resetsOldestFirst().flatMap((reset) => {
    const window = reset.servers.get(region);
    return window !== undefined && from < window.from && window.from < to
      ? [{ ...window, whose: reset.whose, resetDay: dayOf(reset.opens) }]
      : [];
  });
}

/**
 * When ranked opens again on a server that is changing over at this moment, or
 * `null` when it is open.
 */
export function rankedClosedUntil(region: ResetServer, now: Date): Date | null {
  for (const reset of resetsOldestFirst()) {
    const window = reset.servers.get(region);
    if (window !== undefined && window.from <= now && now < window.until) {
      return window.until;
    }
  }
  return null;
}
