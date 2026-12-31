import { z } from "zod";
import { STORM_SKILLS } from "@shepherdjerred/storm-stats/shared/contract.ts";

const Level = z.number().int().min(0).max(1000);
const Named = {
  id: z.string().regex(/^[a-z][a-z0-9_]*$/u),
  name: z.string().min(1),
  description: z.string().min(1),
  /** The skill level that unlocks it. */
  level: Level,
};

export const PERK_KINDS = [
  "constant",
  "specialization_1",
  "specialization_2",
] as const;

/** The server's skills with everything each one unlocks. */
export const SkillsCatalogSchema = z.strictObject({
  /** In menu order. */
  categories: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        name: z.string().min(1),
        skills: z.array(z.enum(STORM_SKILLS)).min(1),
      }),
    )
    .length(4),
  /** Mastery ranks, lowest first. */
  tiers: z
    .array(z.strictObject({ name: z.string().min(1), level: Level }))
    .min(1),
  skills: z
    .array(
      z.strictObject({
        id: z.enum(STORM_SKILLS),
        name: z.string().min(1),
        summary: z.string().min(1),
        perks: z
          .array(z.strictObject({ ...Named, kind: z.enum(PERK_KINDS) }))
          .min(1),
        abilities: z.array(z.strictObject(Named)).min(1),
      }),
    )
    .length(STORM_SKILLS.length),
});
export type SkillsCatalog = z.infer<typeof SkillsCatalogSchema>;
export type SkillDefinition = SkillsCatalog["skills"][number];
export type SkillPerkDefinition = SkillDefinition["perks"][number];
