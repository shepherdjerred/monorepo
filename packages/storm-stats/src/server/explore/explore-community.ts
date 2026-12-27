import type { Database } from "bun:sqlite";
import {
  JOIN_BUCKETS,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  addCalendarDays,
  MINUTE_MS,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type { ExplorerPlayer } from "./explore-activity.ts";

type JoinBucket = (typeof JOIN_BUCKETS)[number];
type Acquisition = NonNullable<ExploreResponse["acquisition"]>;

function addressBucket(input: string | null): JoinBucket {
  const hostname = input
    ?.trim()
    .toLowerCase()
    .replace(/:\d{1,5}$/u, "")
    .replace(/\.$/u, "");
  return JOIN_BUCKETS.find((address) => address === hostname) ?? "unattributed";
}

export function joinSources(
  db: Database,
  from: string,
  to: string,
): Acquisition["sources"] {
  // Session starts are successful joins. Group by the existing address, never
  // expose raw hosts, bounce reasons or private filters in this report.
  const buckets = new Map(
    JOIN_BUCKETS.map((address) => [
      address,
      { address, sessions: 0, firstJoins: 0, bounces: 0 },
    ]),
  );
  const visits = db.query<
    {
      address: string | null;
      at_time: string;
      is_first: number;
      first_seen_at: string | null;
      bounce: number;
    },
    [string, string, string, string]
  >(`
    SELECT s.join_address address,s.started_at at_time,
           s.session_id=(SELECT session_id FROM sessions s2 WHERE s2.player_uuid=s.player_uuid ORDER BY started_at,session_id LIMIT 1) is_first,
           p.first_seen_at,0 bounce
    FROM sessions s JOIN players p ON p.uuid=s.player_uuid
    WHERE s.started_at >= ? AND s.started_at < ?
      AND s.player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
    UNION ALL
    SELECT join_address,occurred_at,0,NULL,1 FROM connection_bounces
    WHERE occurred_at >= ? AND occurred_at < ?
      AND (player_uuid IS NULL OR player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST}))`);
  const limit = addCalendarDays(to, 2);
  for (const visit of visits.iterate(from, limit, from, limit)) {
    const day = toPacificDay(visit.at_time);
    if (day < from || day > to) continue;
    const bucket = buckets.get(addressBucket(visit.address));
    if (!bucket) throw new Error("Missing public address bucket");
    if (visit.bounce === 1) bucket.bounces++;
    else {
      bucket.sessions++;
      if (
        visit.is_first === 1 &&
        visit.first_seen_at !== null &&
        day === toPacificDay(visit.first_seen_at)
      )
        bucket.firstJoins++;
    }
  }
  return [...buckets.values()];
}

// In each world, an interval overlaps a previous one iff it starts before
// the latest end. If several players overlap, all but the newest were already
// counted. Repeated intervals for the same player never count as a pair.
function together(db: Database, from: string, to: string) {
  const sampled = new Set<string>();
  const overlapping = new Set<string>();
  const intervals = db.query<
    {
      player_uuid: string;
      world: string;
      started_at: string;
      ended_at: string;
    },
    [string, string]
  >(`
    SELECT player_uuid,world,started_at,ended_at FROM session_intervals
    WHERE pacific_day BETWEEN ? AND ? AND world <> 'other' AND ended_at > started_at
      AND player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
    ORDER BY started_at`);
  const latest = new Map<string, { end: number; uuid: string }>();
  for (const row of intervals.iterate(from, to)) {
    const uuid = row.player_uuid;
    sampled.add(uuid);
    const last = latest.get(row.world);
    const end = Date.parse(row.ended_at);
    if (last && last.end > Date.parse(row.started_at) && last.uuid !== uuid) {
      overlapping.add(uuid);
      overlapping.add(last.uuid);
    }
    if (!last || last.end < end) latest.set(row.world, { end, uuid });
  }
  return {
    sampled: sampled.size,
    playedTogether: sampled.size === 0 ? null : overlapping.size,
  };
}

export function community(
  db: Database,
  players: Iterable<ExplorerPlayer>,
  { from, to }: { from: string; to: string },
  now: string,
): NonNullable<ExploreResponse["community"]> {
  let townMembers = 0,
    townKnown = 0;
  for (const player of players) {
    if (player.milestones.town !== "unknown") townKnown++;
    if (player.milestones.town === "yes") townMembers++;
  }
  const updated = db
    .query<{ updated_at: string }, []>(
      "SELECT updated_at FROM stats_collection_coverage WHERE stream='friends'",
    )
    .get();
  const fresh =
    updated !== null &&
    Date.parse(now) - Date.parse(updated.updated_at) <= 10 * MINUTE_MS &&
    updated.updated_at <= now;
  const links = fresh
    ? db
        .query<{ friendships: number; people: number }, []>(`
    WITH edges AS (
      SELECT player_low,player_high FROM friendships
      WHERE player_low NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
        AND player_high NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
    )
    SELECT COUNT(*) friendships, (SELECT COUNT(*) FROM (
      SELECT player_low FROM edges UNION SELECT player_high FROM edges
    )) people FROM edges`)
        .get()
    : null;
  return {
    townMembers,
    townKnown,
    ...together(db, from, to),
    friendsUpdatedAt: updated?.updated_at ?? null,
    friendships: links?.friendships ?? null,
    playersWithFriends: links?.people ?? null,
  };
}
