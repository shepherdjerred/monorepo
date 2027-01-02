import type { Database } from "bun:sqlite";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import type { StormSkill } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  BOARD_ROWS,
  type BoardId,
  type Leaderboard,
} from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import { compareEntries, type Board } from "./entry.ts";
import { kills, mobs } from "./fighting.ts";
import {
  colosseum,
  crystals,
  searchAndDestroy,
  survivalArena,
} from "./games.ts";
import { playtime } from "./playing.ts";
import {
  advancements,
  quests,
  skillBoard,
  spells,
  tracks,
} from "./progress.ts";
import {
  blocks,
  bosses,
  elytra,
  fish,
  ores,
  survival,
  trades,
} from "./vanilla.ts";

const BOARDS: Readonly<Record<Exclude<BoardId, "skills">, Board>> = {
  playtime,
  survival,
  blocks,
  ores,
  elytra,
  fish,
  trades,
  advancements,
  quests,
  tracks,
  spells,
  kills,
  mobs,
  bosses,
  "search-and-destroy": searchAndDestroy,
  colosseum,
  "survival-arena": survivalArena,
  crystals,
};

/** The boards that say which town the top three live in. */
const WITH_TOWNS: ReadonlySet<BoardId> = new Set([
  "playtime",
  "tracks",
  "crystals",
]);

function towns(db: Database): ReadonlyMap<string, string> {
  return new Map(
    db
      .query<{ uuid: string; town: string }, []>(
        `SELECT player_uuid AS uuid, town_name AS town FROM player_gameplay
         WHERE town_name IS NOT NULL`,
      )
      .all()
      .map(({ uuid, town }) => [uuid, town]),
  );
}

/**
 * Everyone on a board, best first, before the data rules. Someone with nothing
 * to count is not on it.
 */
export function rankedBoard(
  db: Database,
  now: Date,
  id: BoardId,
  skill: StormSkill,
) {
  const load = id === "skills" ? skillBoard(skill) : BOARDS[id];
  return load(db, now)
    .filter((entry) => entry.value > 0)
    .toSorted(compareEntries);
}

/** A board's top places. */
export function queryLeaderboard(
  db: Database,
  now: Date,
  id: BoardId,
  skill: StormSkill,
): Leaderboard {
  const ranked = rankedBoard(db, now, id, skill);
  const skinHashOf = loadSkinHashLookup(db);
  const townOf = WITH_TOWNS.has(id) ? towns(db) : new Map<string, string>();
  return {
    rows: topPlayers(db, ranked, BOARD_ROWS).map((entry) => ({
      uuid: entry.uuid,
      name: entry.name,
      skinHash: skinHashOf(entry.uuid),
      town: townOf.get(entry.uuid) ?? null,
      value: entry.value,
      details: { ...entry.details },
    })),
  };
}
