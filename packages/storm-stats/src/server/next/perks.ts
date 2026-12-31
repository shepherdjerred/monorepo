import {
  loadPerkSkill,
  loadPerkSkills,
} from "@shepherdjerred/storm-stats/server/queries/perks/skills.ts";
import { loadPerkStargates } from "@shepherdjerred/storm-stats/server/queries/perks/stargates.ts";
import { loadPerkTracks } from "@shepherdjerred/storm-stats/server/queries/perks/tracks.ts";
import { loadPerkUsage } from "@shepherdjerred/storm-stats/server/queries/perks/usage.ts";
import { PERK_SKILLS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/perks/skills-api.ts";
import { SKILLS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";
import {
  PERK_STARGATES_API_PATH,
  PERK_TRACKS_API_PATH,
  PERK_USAGE_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import type { NextRead } from "./read.ts";

export const perksReads: readonly NextRead[] = [
  {
    path: PERK_TRACKS_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadPerkTracks(db, now) }),
  },
  {
    path: PERK_USAGE_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadPerkUsage(db, now) }),
  },
  {
    path: PERK_STARGATES_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadPerkStargates(db, now) }),
  },
  {
    path: PERK_SKILLS_API_PATH,
    read: ({ db }) => ({ status: 200, body: loadPerkSkills(db) }),
  },
  {
    path: `${PERK_SKILLS_API_PATH}/:skill`,
    read: ({ db, params }) => {
      const skill = SKILLS_CATALOG.skills.find(
        ({ id }) => id === params["skill"],
      );
      return skill === undefined
        ? { status: 404, error: "Unknown skill" }
        : { status: 200, body: loadPerkSkill(db, skill) };
    },
  },
];
