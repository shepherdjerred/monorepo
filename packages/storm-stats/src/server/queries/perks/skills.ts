import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import { STORM_SKILLS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  SKILLS_CATALOG,
  unlockLevels,
} from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";
import type { SkillDefinition } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog-schema.ts";
import {
  PerkSkillResponseSchema,
  PerkSkillsResponseSchema,
  type PerkSkillResponse,
  type PerkSkillsResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/skills-api.ts";
import { loadPerkPeople, type PerkPerson } from "./people.ts";

const BEST_SHOWN = 5;
const MOST_PLAYED = 25;

/**
 * Everyone with a level in `skill`, highest first; experience separates equal
 * levels.
 */
function rank(db: Database, people: readonly PerkPerson[], skill: string) {
  const experience = new Map(
    db
      .query<{ uuid: string; xp: string }, []>(
        "SELECT player_uuid AS uuid, skill_xp_json AS xp FROM player_progression",
      )
      .all()
      .map(({ uuid, xp }) => [uuid, parseNumberRecordJson(xp)[skill] ?? 0]),
  );
  return people
    .map(({ player, skills }) => ({ player, level: skills[skill] ?? 0 }))
    .filter(({ level }) => level > 0)
    .toSorted(
      (a, b) =>
        b.level - a.level ||
        (experience.get(b.player.uuid) ?? 0) -
          (experience.get(a.player.uuid) ?? 0),
    );
}

export function loadPerkSkills(db: Database): PerkSkillsResponse {
  const people = loadPerkPeople(db);
  return PerkSkillsResponseSchema.parse({
    skills: STORM_SKILLS.map((skill) => ({
      skill,
      best: rank(db, people, skill)[0] ?? null,
    })),
  });
}

/** The listed players who have played longest in 2026. */
function mostPlayed(db: Database, people: readonly PerkPerson[]): PerkPerson[] {
  const played = new Map(
    db
      .query<{ uuid: string; ms: number }, []>(
        `SELECT player_uuid AS uuid, SUM(active_ms) AS ms FROM sessions
         WHERE ${sinceStatsStart("started_at")} GROUP BY player_uuid`,
      )
      .all()
      .map(({ uuid, ms }) => [uuid, ms]),
  );
  return people
    .toSorted(
      (a, b) =>
        (played.get(b.player.uuid) ?? 0) - (played.get(a.player.uuid) ?? 0),
    )
    .slice(0, MOST_PLAYED);
}

export function loadPerkSkill(
  db: Database,
  skill: SkillDefinition,
): PerkSkillResponse {
  const people = loadPerkPeople(db);
  const ranked = rank(db, people, skill.id);
  const sample = mostPlayed(db, people);
  const { tiers } = SKILLS_CATALOG;
  return PerkSkillResponseSchema.parse({
    best: ranked.slice(0, BEST_SHOWN),
    mastery: {
      players: sample.length,
      tiers: tiers.map((tier, index) => {
        const above = tiers[index + 1]?.level ?? Number.POSITIVE_INFINITY;
        return sample.filter(({ skills }) => {
          const level = skills[skill.id] ?? 0;
          return level >= tier.level && level < above;
        }).length;
      }),
    },
    reached: unlockLevels(skill).map((level) => ({
      level,
      players: ranked.filter((holder) => holder.level >= level).length,
    })),
  });
}
