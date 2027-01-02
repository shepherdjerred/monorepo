import type { Database } from "bun:sqlite";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import {
  namedPlayers,
  topPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import type { AdventurePlayer } from "@shepherdjerred/storm-stats/shared/next/adventure.ts";

type Named = { readonly uuid: string; readonly name: string };

/** Turns rows about people into the players a page may name. */
export function people(db: Database) {
  const skinHashOf = loadSkinHashLookup(db);
  const player = ({ uuid, name }: Named): AdventurePlayer => ({
    uuid,
    name,
    skinHash: skinHashOf(uuid),
  });
  return {
    player,
    /** For something that isn't a ranking, such as a feed of events. */
    named: <T extends Named>(rows: readonly T[]): T[] => namedPlayers(rows),
    /** A ranking's top places, from every row, best first. */
    top: <T extends Named>(rows: readonly T[], limit: number): T[] =>
      topPlayers(db, rows, limit),
    /** One person, or null if they may not be named. */
    one: (row: Named): AdventurePlayer | null =>
      topPlayers(db, [row], 1).length === 0 ? null : player(row),
  };
}

/**
 * Highest first; a tie goes to the tie-break number, then name and then id. A
 * ranking with a Leaderboards board takes that board's tie-break.
 */
export function byCount<T extends Named>(
  value: (row: T) => number,
  tiebreak: (row: T) => number = () => 0,
) {
  return (a: T, b: T): number =>
    value(b) - value(a) ||
    tiebreak(b) - tiebreak(a) ||
    a.name.localeCompare(b.name) ||
    a.uuid.localeCompare(b.uuid);
}
