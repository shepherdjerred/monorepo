import type { Database } from "bun:sqlite";
import {
  STORM_TRACKS,
  type StormSkill,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import type { Board, Entry } from "./entry.ts";

export function advancements(db: Database): Entry[] {
  return db
    .query<{ uuid: string; name: string; storm: number; vanilla: number }, []>(
      `SELECT p.uuid, p.name, g.advancements_storm_count AS storm,
              g.advancements_vanilla_count AS vanilla
       FROM player_progression AS g
       JOIN players AS p ON p.uuid = g.player_uuid`,
    )
    .all()
    .map(({ uuid, name, storm, vanilla }) => ({
      uuid,
      name,
      value: storm + vanilla,
      tiebreak: [storm],
      details: { storm, vanilla },
    }));
}

export function quests(db: Database): Entry[] {
  return db
    .query<
      {
        uuid: string;
        name: string;
        points: number;
        completed: number;
        collections: number;
        daily: number;
        weekly: number;
      },
      []
    >(
      `SELECT p.uuid, p.name, COALESCE(g.quest_points, 0) AS points,
              c.quests_completed AS completed,
              COALESCE(g.quest_collections, 0) AS collections,
              COALESCE(g.daily_bounties_completed, 0) AS daily,
              COALESCE(g.weekly_bounties_completed, 0) AS weekly
       FROM player_gameplay AS c
       JOIN players AS p ON p.uuid = c.player_uuid
       LEFT JOIN player_progression AS g ON g.player_uuid = c.player_uuid`,
    )
    .all()
    .map(({ uuid, name, points, ...details }) => ({
      uuid,
      name,
      value: points,
      tiebreak: [details.completed],
      details,
    }));
}

export function tracks(db: Database): Entry[] {
  return db
    .query<{ uuid: string; name: string; tracks: string }, []>(
      `SELECT p.uuid, p.name, g.tracks_json AS tracks
       FROM player_gameplay AS g
       JOIN players AS p ON p.uuid = g.player_uuid`,
    )
    .all()
    .map((row) => {
      const levels = parseNumberRecordJson(row.tracks);
      const details = Object.fromEntries(
        STORM_TRACKS.map((track) => [track, levels[track] ?? 0]),
      );
      return {
        uuid: row.uuid,
        name: row.name,
        value: Object.values(details).reduce((sum, level) => sum + level, 0),
        details,
      };
    });
}

export function spells(db: Database): Entry[] {
  return db
    .query<
      {
        uuid: string;
        name: string;
        casts: number;
        known: number;
        foci: number;
      },
      []
    >(
      `SELECT p.uuid, p.name, g.spell_casts_total AS casts,
              g.spells_unlocked AS known, g.spell_foci_count AS foci
       FROM player_progression AS g
       JOIN players AS p ON p.uuid = g.player_uuid`,
    )
    .all()
    .map(({ uuid, name, casts, known, foci }) => ({
      uuid,
      name,
      value: casts,
      tiebreak: [known],
      details: { known, foci },
    }));
}

/** One skill, by level and then experience. */
export function skillBoard(skill: StormSkill): Board {
  return (db) =>
    db
      .query<
        { uuid: string; name: string; levels: string; xp: string | null },
        []
      >(
        `SELECT p.uuid, p.name, c.skills_json AS levels, g.skill_xp_json AS xp
         FROM player_gameplay AS c
         JOIN players AS p ON p.uuid = c.player_uuid
         LEFT JOIN player_progression AS g ON g.player_uuid = c.player_uuid`,
      )
      .all()
      .map((row) => {
        const level = parseNumberRecordJson(row.levels)[skill] ?? 0;
        const xp =
          row.xp === null ? 0 : (parseNumberRecordJson(row.xp)[skill] ?? 0);
        return {
          uuid: row.uuid,
          name: row.name,
          value: level,
          tiebreak: [xp],
          details: { xp },
        };
      });
}
