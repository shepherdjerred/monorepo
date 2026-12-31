import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import type { BotRow } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { sum } from "./people.ts";

type Bond = {
  readonly uuid: string;
  readonly personality_id: string;
  readonly bot_name: string;
  readonly matches_together: number;
};

export function queryBots(db: Database): {
  bots: BotRow[];
  playedWith: { id: string; name: string; matches: number }[];
} {
  const bots = db
    .query<BotRow, []>(
      `SELECT personality_id AS id, display_name AS name, matches, wins, kills,
              deaths, plants, defuses, mu AS rating
       FROM rwf_bots
       ORDER BY mu DESC, wins DESC, display_name`,
    )
    .all();
  const bonds = countedPlayers(
    db
      .query<Bond, []>(
        `SELECT player_uuid AS uuid, personality_id, bot_name, matches_together
         FROM player_bot_bonds
         WHERE matches_together > 0`,
      )
      .all(),
  );
  const playedWith = [
    ...Map.groupBy(bonds, (bond) => bond.personality_id).entries(),
  ]
    .map(([id, own]) => ({
      id,
      name: own[0]?.bot_name ?? "",
      matches: sum(own, (bond) => bond.matches_together),
    }))
    .toSorted((a, b) => b.matches - a.matches || a.name.localeCompare(b.name))
    .slice(0, 8);
  return { bots, playedWith };
}
