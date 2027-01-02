/**
 * Reads the game server's skills module for every skill, perk and ability. The
 * perks are defined in Java, so this reads those files' registration calls and
 * fails on any it can't read. The result is committed
 * (`shared/next/perks/skills-catalog.json`).
 */
import { z } from "zod";
import {
  SkillsCatalogSchema,
  type SkillsCatalog,
} from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog-schema.ts";
import { THE_STORM } from "./tracks-source.ts";

export const SKILLS_CATALOG_FILE = new URL(
  "../../../shared/next/perks/skills-catalog.json",
  import.meta.url,
);

const MODULE = "plugin/modules/skills/src/main/";
const DOMAIN = `${MODULE}java/com/shepherdjerred/thestorm/skills/domain/`;

export const SKILLS_SOURCES = {
  copy: `${MODULE}resources/copy/skills.yml`,
  skill: `${DOMAIN}Skill.java`,
  tier: `${DOMAIN}SkillTier.java`,
  kind: `${DOMAIN}PerkKind.java`,
  abilities: `${DOMAIN}AbilityRules.java`,
  gathering: `${DOMAIN}GatheringPerks.java`,
  combat: `${DOMAIN}CombatPerks.java`,
  craft: `${DOMAIN}CraftUtilityPerks.java`,
  adventure: `${DOMAIN}AdventureArcanePerks.java`,
} as const;

export type SkillsFiles = Readonly<Record<keyof typeof SKILLS_SOURCES, string>>;

const Text = z.string().min(1);
const Entry = z.object({ name: Text, description: Text });
const CopySchema = z.object({
  category: z.record(z.string(), Text),
  tier: z.record(z.string(), Text),
  skill: z.record(z.string(), Text),
  /** Ability entries are objects, beside the ability messages. */
  ability: z.record(z.string(), z.union([Entry, Text])),
  perk: z.record(z.string(), Entry),
});
type Copy = z.infer<typeof CopySchema>;

/** `super_breaker` as `SuperBreaker`, the way the copy's accessors are named. */
function pascal(id: string): string {
  return id
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

function required(value: string | undefined, what: string): string {
  if (value === undefined) throw new Error(`Couldn't read ${what}`);
  return value;
}

/** Every match of `pattern`, which must account for every `marker`. */
function everyMatch(
  source: string,
  marker: RegExp,
  pattern: RegExp,
  what: string,
): RegExpExecArray[] {
  const matches = [...source.matchAll(pattern)];
  const expected = [...source.matchAll(marker)].length;
  if (expected === 0 || matches.length !== expected) {
    throw new Error(
      `Read ${String(matches.length)} of ${String(expected)} ${what}`,
    );
  }
  return matches;
}

/** A definition's copy accessors must name its own id. */
function checkCopy(
  prefix: "perk" | "ability",
  id: string,
  name: string,
  description: string,
): void {
  const stem = `${prefix}${pascal(id)}`;
  if (name !== `${stem}Name` || description !== `${stem}Description`) {
    throw new Error(`"${id}" takes its words from ${name} and ${description}`);
  }
}

function parsePerks(source: string, kindLevels: ReadonlyMap<string, number>) {
  const skills = new Map(
    [...source.matchAll(/var s = Skill\.([A-Z]+);/gu)].map((match) => [
      match.index,
      required(match[1], "a perk's skill").toLowerCase(),
    ]),
  );
  const calls = everyMatch(
    source,
    /\breg\.\w+\(/gu,
    /\breg\.(constant|spec1|spec2)\(\s*s,\s*(?:(\d+),\s*)?new PerkMeta\(\s*"([a-z0-9_]+)",\s*SkillsCopy\.(\w+)\(\),\s*SkillsCopy\.(\w+)\(\)\)/gu,
    "perks",
  );
  return calls.map((match) => {
    const [, call, level, id = "", name = "", description = ""] = match;
    checkCopy("perk", id, name, description);
    const kind =
      call === "constant"
        ? "constant"
        : call === "spec1"
          ? "specialization_1"
          : "specialization_2";
    // Only constant perks name their own level.
    if ((kind === "constant") !== (level !== undefined))
      throw new Error(`"${id}" has an unexpected unlock level`);
    const skill = [...skills].findLast(([at]) => at < match.index)?.[1];
    return {
      id,
      kind,
      skill: required(skill, `the skill of "${id}"`),
      level: level === undefined ? kindLevels.get(kind) : Number(level),
    };
  });
}

function parseAbilities(source: string) {
  const levels = new Map(
    [...source.matchAll(/int TIER_(\d)_UNLOCK = (\d+);/gu)].map(
      ([, tier, level]) => [tier, Number(level)],
    ),
  );
  return everyMatch(
    source,
    /\breg\.\w+\(/gu,
    /\breg\.tier(\d)\(\s*Skill\.([A-Z]+),\s*"([a-z0-9_]+)",\s*SkillsCopy\.(\w+)\(\),\s*SkillsCopy\.(\w+)\(\)\)/gu,
    "abilities",
  ).map(([, tier, skill = "", id = "", name = "", description = ""]) => {
    checkCopy("ability", id, name, description);
    return { id, skill: skill.toLowerCase(), level: levels.get(tier) };
  });
}

function parseSkills(source: string) {
  const body = required(
    /public enum Skill \{([\s\S]*?);\n/u.exec(source)?.[1],
    "the skills",
  );
  return everyMatch(
    body,
    /SkillCategory\.\w+/gu,
    /\b([A-Z]+)\(\s*SkillsCopy\.\w+\(\),\s*SkillCategory\.([A-Z_]+),\s*SkillsCopy\.\w+\(\)\)/gu,
    "skills",
  ).map(([, id = "", category = ""]) => ({
    id: id.toLowerCase(),
    category: category.toLowerCase(),
  }));
}

function parseTiers(source: string, copy: Copy) {
  const body = required(
    /public enum SkillTier \{([\s\S]*?);\n/u.exec(source)?.[1],
    "the mastery tiers",
  );
  return everyMatch(
    body,
    /SkillsCopy\./gu,
    /\b([A-Z]+)\((\d+), SkillsCopy\.\w+\(\), "#[0-9A-Fa-f]{6}"\)/gu,
    "mastery tiers",
  ).map(([, id = "", level]) => ({
    name: copy.tier[id.toLowerCase()],
    level: Number(level),
  }));
}

/** The copy and the code must list the same things. */
function sameIds(
  what: string,
  defined: readonly string[],
  written: readonly string[],
): void {
  const unused = written.filter((id) => !defined.includes(id));
  const unwritten = defined.filter((id) => !written.includes(id));
  const repeated = defined.filter((id, at) => defined.indexOf(id) !== at);
  if (repeated.length > 0) {
    throw new Error(`${what} defined twice in code: ${repeated.join(", ")}`);
  }
  if (unused.length > 0 || unwritten.length > 0) {
    throw new Error(
      `${what} differ between code and copy: ${[...unused, ...unwritten].join(", ")}`,
    );
  }
}

/** A perk or ability of a skill that doesn't exist would be silently dropped. */
function checkSkills(
  skills: readonly { readonly id: string }[],
  defined: readonly { readonly id: string; readonly skill: string }[],
): void {
  const known = new Set(skills.map(({ id }) => id));
  const lost = defined.filter(({ skill }) => !known.has(skill));
  if (lost.length > 0) {
    throw new Error(
      `No such skill for: ${lost.map(({ id, skill }) => `${id} (${skill})`).join(", ")}`,
    );
  }
}

export function parseSkillsCatalog(files: SkillsFiles): SkillsCatalog {
  const copy = CopySchema.parse(Bun.YAML.parse(files.copy));
  const kindLevels = new Map(
    [...files.kind.matchAll(/^ {2}([A-Z0-9_]+)\((\d+),/gmu)].map(
      ([, kind = "", level]) => [kind.toLowerCase(), Number(level)],
    ),
  );
  const perks = [
    files.gathering,
    files.combat,
    files.craft,
    files.adventure,
  ].flatMap((source) => parsePerks(source, kindLevels));
  const abilities = parseAbilities(files.abilities);
  sameIds(
    "Perks",
    perks.map(({ id }) => id),
    Object.keys(copy.perk),
  );
  sameIds(
    "Abilities",
    abilities.map(({ id }) => id),
    Object.entries(copy.ability)
      .filter(([, entry]) => typeof entry !== "string")
      .map(([id]) => id),
  );

  const skills = parseSkills(files.skill);
  checkSkills(skills, [...perks, ...abilities]);
  const words = (prefix: "perk" | "ability", id: string) =>
    Entry.parse(copy[prefix][id]);
  const categories = [...new Set(skills.map(({ category }) => category))];
  return SkillsCatalogSchema.parse({
    categories: categories.map((category) => ({
      id: category,
      name: copy.category[category],
      skills: skills
        .filter((skill) => skill.category === category)
        .map(({ id }) => id),
    })),
    tiers: parseTiers(files.tier, copy),
    skills: skills.map(({ id }) => ({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      summary: copy.skill[`${id}_summary`],
      perks: perks
        .filter((perk) => perk.skill === id)
        .map((perk) => ({
          id: perk.id,
          ...words("perk", perk.id),
          level: perk.level,
          kind: perk.kind,
        })),
      abilities: abilities
        .filter((ability) => ability.skill === id)
        .map((ability) => ({
          id: ability.id,
          ...words("ability", ability.id),
          level: ability.level,
        })),
    })),
  });
}

const read = (file: string) => Bun.file(new URL(file, THE_STORM)).text();

export async function readSkillsFiles(): Promise<SkillsFiles> {
  const [
    copy,
    skill,
    tier,
    kind,
    abilities,
    gathering,
    combat,
    craft,
    adventure,
  ] = await Promise.all(
    Object.values(SKILLS_SOURCES).map((file) => read(file)),
  );
  return z
    .strictObject({
      copy: Text,
      skill: Text,
      tier: Text,
      kind: Text,
      abilities: Text,
      gathering: Text,
      combat: Text,
      craft: Text,
      adventure: Text,
    })
    .parse({
      copy,
      skill,
      tier,
      kind,
      abilities,
      gathering,
      combat,
      craft,
      adventure,
    });
}

export async function buildSkillsCatalog(): Promise<SkillsCatalog> {
  return parseSkillsCatalog(await readSkillsFiles());
}
