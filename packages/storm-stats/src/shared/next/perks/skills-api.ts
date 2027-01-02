import { z } from "zod";
import {
  NonNegIntSchema,
  STORM_SKILLS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { PerkPlayerSchema } from "./tracks-api.ts";

export const PERK_SKILLS_API_PATH = "/api/v1/perks/skills";
export const perkSkillApiUrl = (skill: string) =>
  `${PERK_SKILLS_API_PATH}/${skill}`;

const Holder = z.strictObject({
  player: PerkPlayerSchema,
  level: NonNegIntSchema,
});

export const PerkSkillsResponseSchema = z.strictObject({
  /** Each skill's highest level, or null while nobody has any. */
  skills: z.array(
    z.strictObject({
      skill: z.enum(STORM_SKILLS),
      best: Holder.nullable(),
    }),
  ),
});
export type PerkSkillsResponse = z.infer<typeof PerkSkillsResponseSchema>;

export const PerkSkillResponseSchema = z.strictObject({
  /** The highest five, best first. */
  best: z.array(Holder),
  /** The mastery ranks of the most-played players, 25 at most. */
  mastery: z.strictObject({
    players: NonNegIntSchema,
    /** One count for each tier of the catalog, lowest first. */
    tiers: z.array(NonNegIntSchema),
  }),
  /** How many players have reached each level that unlocks something. */
  reached: z.array(
    z.strictObject({ level: NonNegIntSchema, players: NonNegIntSchema }),
  ),
});
export type PerkSkillResponse = z.infer<typeof PerkSkillResponseSchema>;
