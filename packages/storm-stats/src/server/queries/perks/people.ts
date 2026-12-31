import type { Database } from "bun:sqlite";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import {
  parseNumberRecordJson,
  type PlayerGameplayRow,
} from "@shepherdjerred/storm-stats/server/schema.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import type { PerkPlayer } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";

/** One listed player with the levels the server last sent for them. */
export type PerkPerson = {
  readonly player: PerkPlayer;
  readonly tracks: Readonly<Record<string, number>>;
  readonly skills: Readonly<Record<string, number>>;
};

/**
 * Everyone the Perks pages list: named people who have played since records
 * began. Stats holds every saved player's levels, so counting these is a full
 * count of them.
 */
export function loadPerkPeople(db: Database): PerkPerson[] {
  const skinHash = loadSkinHashLookup(db);
  const rows = db
    .query<
      Pick<PlayerGameplayRow, "tracks_json" | "skills_json"> & {
        readonly uuid: string;
        readonly name: string;
      },
      []
    >(
      `SELECT p.uuid, p.name, g.tracks_json, g.skills_json
       FROM player_gameplay AS g JOIN players AS p ON p.uuid = g.player_uuid
       ORDER BY p.name COLLATE NOCASE, p.uuid`,
    )
    .all();
  return topPlayers(db, rows, rows.length).map((row) => ({
    player: { uuid: row.uuid, name: row.name, skinHash: skinHash(row.uuid) },
    tracks: parseNumberRecordJson(row.tracks_json),
    skills: parseNumberRecordJson(row.skills_json),
  }));
}
