import type { Database } from "bun:sqlite";
import type { EconomyWealthResponse } from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import {
  countedPlayers,
  topPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { parsePlayerHomeKind } from "@shepherdjerred/storm-stats/server/player-activity.ts";

const PLAYERS_LISTED = 7;
const TOP_TEN = 10;
const RICHEST_GROUP = 30;
const TOWNS_LISTED = 10;

type Balance = {
  uuid: string;
  name: string;
  crystals: number;
  town_name: string | null;
  town_kind: string | null;
};

/** Midnight Pacific on 2026-11-25, when records began. */
const RECORDS_BEGAN_AT = "2026-11-25T08:00:00.000Z";

/**
 * The accounts a "richest" list may show: those with a session since records
 * began. Not `last_seen_at`, which the server also moves for players who are
 * away. This is the one place to swap for the shared rule in
 * `server/next/rules/` once it exists.
 */
function playedSinceRecordsBegan(db: Database): ReadonlySet<string> {
  const rows = db
    .query<{ uuid: string }, [string, string]>(
      `SELECT DISTINCT player_uuid AS uuid FROM sessions
       WHERE started_at >= ? OR ended_at >= ?`,
    )
    .all(RECORDS_BEGAN_AT, RECORDS_BEGAN_AT);
  return new Set(rows.map(({ uuid }) => uuid));
}

const sum = (rows: readonly Balance[]) =>
  rows.reduce((total, row) => total + row.crystals, 0);

function richestTowns(
  rows: readonly Balance[],
): EconomyWealthResponse["towns"] {
  const towns = new Map<string, number>();
  for (const row of rows) {
    if (row.town_name === null || row.town_kind !== "town") continue;
    towns.set(row.town_name, (towns.get(row.town_name) ?? 0) + row.crystals);
  }
  return [...towns]
    .map(([name, crystals]) => ({ name, crystals }))
    .filter(({ crystals }) => crystals > 0)
    .toSorted((a, b) => b.crystals - a.crystals || a.name.localeCompare(b.name))
    .slice(0, TOWNS_LISTED);
}

/** Today's balances: who holds the crystals. */
export function loadEconomyWealth(db: Database): EconomyWealthResponse {
  const rows = db
    .query<Balance, []>(
      `SELECT player_uuid AS uuid, player_name AS name, crystals,
              town_name, town_kind
       FROM player_gameplay
       ORDER BY crystals DESC, player_name, player_uuid`,
    )
    .all();
  // Everyone's crystals count; only named players who have played take a rank.
  const counted = countedPlayers(rows);
  const played = playedSinceRecordsBegan(db);
  const active = counted.filter(({ uuid }) => played.has(uuid));
  const ranked = topPlayers(
    active.filter(({ crystals }) => crystals > 0),
    RICHEST_GROUP,
  );
  const held = sum(counted);
  const away = held - sum(active);
  const richest = sum(ranked.slice(0, 1));
  const secondToTenth = sum(ranked.slice(1, TOP_TEN));
  const eleventhToThirtieth = sum(ranked.slice(TOP_TEN));
  const skinHashOf = loadSkinHashLookup(db);
  const homes = { town: 0, camp: 0, none: 0 };
  for (const row of ranked)
    homes[
      row.town_name === null
        ? "none"
        : (parsePlayerHomeKind(row.town_kind) ?? "none")
    ] += 1;
  return {
    held,
    shares: {
      richest,
      secondToTenth,
      eleventhToThirtieth,
      everyoneElse: held - away - richest - secondToTenth - eleventhToThirtieth,
      away,
    },
    players: ranked.slice(0, PLAYERS_LISTED).map((row) => ({
      uuid: row.uuid,
      name: row.name,
      skinHash: skinHashOf(row.uuid),
      crystals: row.crystals,
      townName: row.town_name,
    })),
    towns: richestTowns(active),
    homes,
  };
}
