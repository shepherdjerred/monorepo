import catalogJson from "./skills-catalog.json" with { type: "json" };
import { SkillsCatalogSchema } from "./skills-catalog-schema.ts";

export const SKILLS_CATALOG = SkillsCatalogSchema.parse(catalogJson);

/** Every level that unlocks something, lowest first. */
export function unlockLevels(
  skill: (typeof SKILLS_CATALOG.skills)[number],
): number[] {
  return [
    ...new Set([...skill.perks, ...skill.abilities].map(({ level }) => level)),
  ].toSorted((a, b) => a - b);
}
