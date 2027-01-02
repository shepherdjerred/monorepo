import { describe, expect, test } from "vitest";
import {
  buildSkillsCatalog,
  parseSkillsCatalog,
  readSkillsFiles,
  SKILLS_CATALOG_FILE,
} from "./skills-source.ts";

describe("the skills catalog", () => {
  test("refuses a perk or ability written another way", async () => {
    const files = await readSkillsFiles();
    expect(() =>
      parseSkillsCatalog({
        ...files,
        gathering: files.gathering.replace("reg.spec1(", "reg.spec3("),
      }),
    ).toThrow("Read");
    expect(() =>
      parseSkillsCatalog({
        ...files,
        abilities: files.abilities.replace(
          '"super_breaker",',
          "SUPER_BREAKER,",
        ),
      }),
    ).toThrow("Read");
    expect(() =>
      parseSkillsCatalog({
        ...files,
        copy: files.copy.replace(
          "  mining_double_drops:",
          "  mining_triple_drops:",
        ),
      }),
    ).toThrow("Perks differ");
  });

  test("refuses a repeated definition and one for no skill", async () => {
    const files = await readSkillsFiles();
    expect(() =>
      parseSkillsCatalog({
        ...files,
        abilities: files.abilities.replace(
          /reg\.tier\d\(\s*Skill\.[A-Z]+,\s*"[a-z0-9_]+",\s*SkillsCopy\.\w+\(\),\s*SkillsCopy\.\w+\(\)\)/u,
          "$&;\n    $&",
        ),
      }),
    ).toThrow("defined twice");
    expect(() =>
      parseSkillsCatalog({
        ...files,
        abilities: files.abilities.replace(/Skill\.MINING\b/u, "Skill.SAILING"),
      }),
    ).toThrow("No such skill");
  });

  test("the committed copy matches the server's files", async () => {
    // Out of date? Run `bun src/server/next/perks/generate-catalog.ts`.
    await expect(Bun.file(SKILLS_CATALOG_FILE).json()).resolves.toEqual(
      await buildSkillsCatalog(),
    );
  });
});
