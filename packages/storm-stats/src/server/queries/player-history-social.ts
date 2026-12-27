import type { Database } from "bun:sqlite";
import {
  CO_PLAY_DAYS,
  FRIEND_SNAPSHOT_MAX_AGE_MS,
  type OwnerSocialResponse,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import {
  isCitizensNpcUuid,
  isMonitorBotUuid,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  DAY_MS,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

type Interval = { world: string; started_at: string; ended_at: string };
type Friendship = { uuid: string; name: string | null; since: string };
type Range = { start: number; end: number };
type Visits = Map<string, Range[]>;

/** Merge repeated or adjacent samples so a minute together counts only once. */
function visits(
  db: Database,
  uuid: string,
  start: number,
  end: number,
): Visits {
  const intervals = db.query<Interval, [string, string, string, string]>(
    `SELECT world, started_at, ended_at FROM session_intervals
     WHERE player_uuid = ? AND pacific_day >= ? AND ended_at > ? AND ended_at <= ?
       AND world <> 'other'
     ORDER BY started_at`,
  );
  const byWorld: Visits = new Map();
  for (const interval of intervals.iterate(
    uuid,
    toPacificDay(start - DAY_MS),
    new Date(start).toISOString(),
    new Date(end).toISOString(),
  )) {
    const from = Math.max(start, Date.parse(interval.started_at));
    const to = Date.parse(interval.ended_at);
    const ranges = byWorld.get(interval.world) ?? [];
    const last = ranges.at(-1);
    if (last !== undefined && last.end >= from) {
      last.end = Math.max(last.end, to);
    } else if (to > from) {
      ranges.push({ start: from, end: to });
    }
    byWorld.set(interval.world, ranges);
  }
  return byWorld;
}

/** Linear merge of closed intervals, with no timestamp cross product in SQLite. */
function overlap(mine: Range[], ranges: Range[]) {
  let sharedMs = 0;
  let latest = 0;
  let cursor = 0;
  for (const theirs of ranges) {
    let ours = mine[cursor];
    while (ours !== undefined && ours.start < theirs.end) {
      const end = Math.min(theirs.end, ours.end);
      const start = Math.max(theirs.start, ours.start);
      if (end > start) {
        sharedMs += end - start;
        latest = Math.max(latest, end);
      }
      if (ours.end > theirs.end) break;
      cursor += 1;
      ours = mine[cursor];
    }
  }
  return { sharedMs, latest };
}

function coPlay(owner: Visits, friend: Visits) {
  let sharedMs = 0;
  let latest = 0;
  for (const [world, ranges] of friend) {
    const part = overlap(owner.get(world) ?? [], ranges);
    latest = Math.max(latest, part.latest);
    sharedMs += part.sharedMs;
  }
  return {
    sharedMs,
    lastTogether: latest === 0 ? null : new Date(latest).toISOString(),
  };
}

export function queryOwnerSocial(
  db: Database,
  uuid: string,
  nowIso: string,
): OwnerSocialResponse | null {
  const now = Date.parse(nowIso);
  const snapshot = db
    .query<{ updated_at: string }, [string, string]>(
      `SELECT updated_at FROM stats_collection_coverage
       WHERE stream = 'friends' AND updated_at BETWEEN ? AND ?`,
    )
    .get(new Date(now - FRIEND_SNAPSHOT_MAX_AGE_MS).toISOString(), nowIso);
  if (snapshot === null || isMonitorBotUuid(uuid) || isCitizensNpcUuid(uuid)) {
    return null;
  }
  const links = db
    .query<Friendship, [string, string]>(
      `WITH links(uuid, since) AS (
          SELECT player_low, since FROM friendships WHERE player_high = ?
          UNION ALL
          SELECT player_high, since FROM friendships WHERE player_low = ?
        )
        SELECT links.uuid, players.name, links.since
        FROM links LEFT JOIN players ON players.uuid = links.uuid
        ORDER BY players.name_lower, links.uuid`,
    )
    .all(uuid, uuid)
    .filter(
      (link) => !isMonitorBotUuid(link.uuid) && !isCitizensNpcUuid(link.uuid),
    );
  const start = now - CO_PLAY_DAYS * DAY_MS;
  const mine =
    links.length === 0
      ? new Map<string, Range[]>()
      : visits(db, uuid, start, now);
  const friends = links.map((link) => {
    const since = Math.max(start, Date.parse(link.since));
    return { ...link, ...coPlay(mine, visits(db, link.uuid, since, now)) };
  });
  friends.sort((a, b) => b.sharedMs - a.sharedMs);
  return { uuid, checkedAt: nowIso, updatedAt: snapshot.updated_at, friends };
}
