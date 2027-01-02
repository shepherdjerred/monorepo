import type { Database } from "bun:sqlite";
import { STORM_TRACKS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { OverviewSpotlightResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { playedSinceRecordsBegan } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { loadTownsDirectory } from "@shepherdjerred/storm-stats/server/queries/economy.ts";
import { economyCategory } from "@shepherdjerred/storm-stats/server/queries/economy/categories.ts";
import type { EconomyCategory } from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import { fullDays } from "./days.ts";
import { playerLookup } from "./people.ts";

const LISTED = 4;
const DAYS = 7;

function popularTracks(db: Database): OverviewSpotlightResponse["perks"] {
  const rows = countedPlayers(
    db
      .query<{ uuid: string; tracks_json: string }, []>(
        `SELECT player_uuid AS uuid, tracks_json FROM player_gameplay
         WHERE ${playedSinceRecordsBegan("player_gameplay.player_uuid")}`,
      )
      .all(),
  ).map((row) => parseNumberRecordJson(row.tracks_json));
  return STORM_TRACKS.map((track) => {
    const levels = rows
      .map((tracks) => tracks[track] ?? 0)
      .filter((level) => level > 0);
    return {
      track,
      players: levels.length,
      topLevel: Math.max(0, ...levels),
    };
  })
    .filter(({ players }) => players > 0)
    .toSorted(
      (a, b) =>
        b.players - a.players ||
        b.topLevel - a.topLevel ||
        a.track.localeCompare(b.track),
    )
    .slice(0, LISTED);
}

/**
 * Towns with land, so none of the towns kept from older maps, which have
 * none or are marked as heritage.
 */
function biggestTowns(db: Database): OverviewSpotlightResponse["towns"] {
  const playerOf = playerLookup(db);
  const uuidOf = db.query<{ uuid: string }, [string]>(
    "SELECT uuid FROM players WHERE name_lower = ?",
  );
  return loadTownsDirectory(db)
    .filter(({ kind, claims }) => kind === "town" && claims > 0)
    .toSorted(
      (a, b) =>
        b.claims - a.claims ||
        b.members - a.members ||
        a.name.localeCompare(b.name),
    )
    .slice(0, LISTED)
    .map(({ name, claims, members, ownerName }) => {
      const owner =
        ownerName === null ? null : uuidOf.get(ownerName.toLowerCase());
      return {
        name,
        claims,
        members,
        owner: owner === null ? null : playerOf(owner.uuid),
      };
    });
}

function weekOfCrystals(
  db: Database,
  now: Date,
): OverviewSpotlightResponse["economy"] {
  const { first, last } = fullDays(now, DAYS);
  const flows = db
    .query<
      { reason: string; inflows: number; outflows: number },
      [string, string]
    >(
      `SELECT reason, inflows, outflows FROM economy_daily_flows
       WHERE day BETWEEN ? AND ?`,
    )
    .all(first, last);
  const earnedFrom = (source?: EconomyCategory) =>
    flows
      .filter(
        ({ reason }) =>
          source === undefined || economyCategory(reason) === source,
      )
      .reduce((sum, { inflows }) => sum + inflows, 0);
  const earned = earnedFrom();
  const spent = flows.reduce((sum, { outflows }) => sum + outflows, 0);
  return earned === 0 && spent === 0
    ? null
    : {
        earned,
        spent,
        fromEvents: earnedFrom("events"),
        fromQuests: earnedFrom("quests"),
      };
}

export function loadOverviewSpotlight(
  db: Database,
  now: Date,
): OverviewSpotlightResponse {
  return {
    perks: popularTracks(db),
    towns: biggestTowns(db),
    economy: weekOfCrystals(db, now),
  };
}
