import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import type {
  Quester,
  SpellsResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { byCount, people } from "./people.ts";

const CASTERS_LISTED = 10;
const QUESTERS_LISTED = 20;

/** Spells cast, all time. */
export function querySpells(db: Database): SpellsResponse {
  const who = people(db);
  const casters = countedPlayers(
    db
      .query<
        {
          uuid: string;
          name: string;
          casts: number;
          known: number;
          spells: string;
        },
        []
      >(
        `SELECT p.uuid, p.name, g.spell_casts_total AS casts,
                g.spells_unlocked AS known,
                g.spell_cast_breakdown_json AS spells
         FROM player_progression AS g
         JOIN players AS p ON p.uuid = g.player_uuid`,
      )
      .all(),
  ).filter(({ casts }) => casts > 0);
  const totals = new Map<string, number>();
  for (const { spells } of casters)
    for (const [spell, casts] of Object.entries(parseNumberRecordJson(spells)))
      if (casts > 0) totals.set(spell, (totals.get(spell) ?? 0) + casts);
  return {
    casts: casters.reduce((sum, caster) => sum + caster.casts, 0),
    casters: casters.length,
    spells: [...totals]
      .map(([spell, casts]) => ({ spell, casts }))
      .toSorted((a, b) => b.casts - a.casts || a.spell.localeCompare(b.spell)),
    busiest: who
      .top(
        casters.toSorted(
          byCount(
            (row) => row.casts,
            (row) => row.known,
          ),
        ),
        CASTERS_LISTED,
      )
      .map((row) => ({ player: who.player(row), casts: row.casts })),
  };
}

type QuestRow = {
  uuid: string;
  name: string;
  quests: number;
  points: number;
  daily: number;
  weekly: number;
  collections: number;
};

/** Quest records, all time, by points. */
export function queryQuesters(db: Database): Quester[] {
  const who = people(db);
  const rows = db
    .query<QuestRow, []>(
      `SELECT p.uuid, p.name, c.quests_completed AS quests,
              COALESCE(g.quest_points, 0) AS points,
              COALESCE(g.daily_bounties_completed, 0) AS daily,
              COALESCE(g.weekly_bounties_completed, 0) AS weekly,
              COALESCE(g.quest_collections, 0) AS collections
       FROM player_gameplay AS c
       JOIN players AS p ON p.uuid = c.player_uuid
       LEFT JOIN player_progression AS g ON g.player_uuid = c.player_uuid
       WHERE c.quests_completed > 0 OR g.quest_points > 0`,
    )
    .all()
    .toSorted(
      (a, b) =>
        b.points - a.points || byCount<QuestRow>((row) => row.quests)(a, b),
    );
  return who.top(rows, QUESTERS_LISTED).map((row) => ({
    player: who.player(row),
    quests: row.quests,
    points: row.points,
    daily: row.daily,
    weekly: row.weekly,
    collections: row.collections,
  }));
}
