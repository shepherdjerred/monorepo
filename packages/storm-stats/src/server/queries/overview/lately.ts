import type { Database } from "bun:sqlite";
import type { OverviewLatelyResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { loadTownsDirectory } from "@shepherdjerred/storm-stats/server/queries/economy.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { daysAgo } from "./days.ts";
import { loadArenaRuns, loadForges, runTeam } from "./events-log.ts";
import { opensTab, revealsPlace } from "./places.ts";
import { playerLookup } from "./people.ts";

const LISTED = 5;
const DAYS = 30;
/** Tier I is what every first try makes. */
const LOWEST_TIER_LISTED = 2;

type Item = OverviewLatelyResponse["items"][number];
type Dated = { readonly at: string; readonly item: Item };

function forged(db: Database, since: string): Dated[] {
  const playerOf = playerLookup(db);
  return loadForges(db)
    .filter(({ at, tier }) => at >= since && tier >= LOWEST_TIER_LISTED)
    .flatMap(({ id, at, uuid, material, tier }) => {
      const player = playerOf(uuid);
      if (player === null) return [];
      const day = toPacificDay(at);
      return [{ at, item: { id, day, player, kind: "shard", material, tier } }];
    });
}

function won(db: Database, since: string): Dated[] {
  const playerOf = playerLookup(db);
  return loadArenaRuns(db)
    .filter(({ at, victory }) => at >= since && victory === 1)
    .flatMap(({ id, at, arena }) => {
      const team = runTeam(db, id, playerOf);
      if (team === null) return [];
      const { player, size } = team;
      const day = toPacificDay(at);
      return [
        {
          at,
          item: { id, day, player, kind: "arena", arena, others: size - 1 },
        },
      ];
    });
}

/** New towns and camps with land, named after whoever leads them. */
function founded(db: Database, since: string): Dated[] {
  const playerOf = playerLookup(db);
  const uuidOf = db.query<{ uuid: string }, [string]>(
    "SELECT uuid FROM players WHERE name_lower = ?",
  );
  return loadTownsDirectory(db).flatMap((town) => {
    const { name, kind, claims, createdAt: at, ownerName } = town;
    if (kind === "heritage" || claims === 0) return [];
    if (at === null || ownerName === null || at < since) return [];
    const owner = uuidOf.get(ownerName.toLowerCase());
    const player = owner === null ? null : playerOf(owner.uuid);
    if (player === null) return [];
    const day = toPacificDay(at);
    return [
      {
        at,
        item: {
          id: `founded ${name}`,
          day,
          player,
          kind: "founded",
          name,
          home: kind,
        },
      },
    ];
  });
}

/**
 * The server's own advancements, without those that say where someone went.
 * Vanilla ones can too, so none of those is listed.
 */
function earned(db: Database, since: string): Dated[] {
  const playerOf = playerLookup(db);
  return db
    .query<
      { id: string; at: string; uuid: string; key: string; title: string },
      [string]
    >(
      `SELECT event_id AS id, occurred_at AS at, player_uuid AS uuid,
              advancement_key AS key, title
       FROM advancement_events
       WHERE namespace = 'thestorm' AND occurred_at >= ?
       ORDER BY occurred_at DESC, event_id`,
    )
    .all(since)
    .filter(({ key }) => !revealsPlace(key) && !opensTab(key))
    .flatMap(({ id, at, uuid, title }) => {
      const player = playerOf(uuid);
      if (player === null) return [];
      const day = toPacificDay(at);
      return [{ at, item: { id, day, player, kind: "advancement", title } }];
    });
}

/** The newest things, one of a kind for each player and day. */
export function loadOverviewLately(
  db: Database,
  now: Date,
): OverviewLatelyResponse {
  const since = daysAgo(now, DAYS);
  const all = [forged, won, founded, earned]
    .flatMap((load) => load(db, since))
    .toSorted(
      (a, b) => b.at.localeCompare(a.at) || a.item.id.localeCompare(b.item.id),
    );
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const { item } of all) {
    const key = `${item.kind} ${item.day} ${item.player.uuid}`;
    if (seen.has(key) || items.length === LISTED) continue;
    seen.add(key);
    items.push(item);
  }
  return { items };
}
