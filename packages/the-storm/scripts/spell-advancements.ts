#!/usr/bin/env bun
/**
 * Writes one advancement per spell in the Spells tab
 * (`d_spells/<id>.json`) from the `spell(...)` lines in the advancements
 * module's ordered spell builders (and extracted `copy/advancements.yml`). A new
 * spell's advancement is then one builder/copy entry plus this command. CatalogTest
 * checks the files against the Catalog and every SpellKind; `--check` fails
 * when a file differs from what this script writes, byte for byte, or when a
 * spell file has no Catalog line.
 *
 *   bun scripts/spell-advancements.ts          # write the files
 *   bun scripts/spell-advancements.ts --check  # verify them
 */
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const ROOT = path.resolve(import.meta.dir, "..");
const ADVANCEMENTS = path.join(ROOT, "plugin/modules/advancements/src/main");
const SPELL_BUILDERS = [
  "SpellCoreCatalogParts.java",
  "SpellBatchThreeFourCatalogParts.java",
  "SpellBatchFiveOneCatalogParts.java",
].map((name) =>
  path.join(
    ADVANCEMENTS,
    "java/com/shepherdjerred/thestorm/advancements/domain",
    name,
  ),
);
const COPY_CATALOG = path.join(ADVANCEMENTS, "resources/copy/advancements.yml");
const FOLDER = path.join(
  ADVANCEMENTS,
  "resources/datapacks/quiet-iron-pick/data/thestorm/advancement/d_spells",
);

/** Files in the folder the Catalog writes by hand, not per spell. */
const HAND_WRITTEN = new Set(["first.json"]);

export type SpellAdvancement = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
};

export type AdvancementsCopyCatalog = ReadonlyMap<
  string,
  { readonly title: string; readonly description: string }
>;

type MatchedSpell = {
  readonly index: number;
  readonly spell: SpellAdvancement;
};

const CopyEntrySchema = z.object({
  title: z.string(),
  description: z.string(),
});

const AdvancementsCopySchema = z.object({
  spells: z.record(z.string(), z.unknown()),
});

const JAVA_STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const SPELL_LINE = new RegExp(
  String.raw`\bspell\(\s*out,\s*"([a-z]+)",\s*new Copy\(\s*` +
    `${JAVA_STRING},\\s*${JAVA_STRING},\\s*${JAVA_STRING}` +
    String.raw`\s*\)\s*\);`,
  "g",
);
const SPELL_COPY_LINE = new RegExp(
  String.raw`\bspell\(\s*out,\s*"([a-z]+)",\s*new Copy\(\s*` +
    String.raw`AdvancementsCopy\.(spells[A-Za-z]+Title)\(\),\s*` +
    String.raw`AdvancementsCopy\.(spells[A-Za-z]+Description)\(\),\s*` +
    JAVA_STRING +
    String.raw`\s*\)\s*\);`,
  "g",
);
const SPELL_CALL = /\bspell\(\s*out,/g;

/** A Java string literal's body as text; Java and JSON share these escapes. */
function javaString(body: string): string {
  const text: unknown = JSON.parse(`"${body}"`);
  if (typeof text !== "string") {
    throw new TypeError(`not a string literal: ${body}`);
  }
  return text;
}

function capitalize(word: string): string {
  return word.length === 0
    ? word
    : `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`;
}

/** Parses `spells.<id>.{title,description}` entries from `copy/advancements.yml`. */
export function parseAdvancementsCopy(
  yamlText: string,
): AdvancementsCopyCatalog {
  const parsed = AdvancementsCopySchema.parse(Bun.YAML.parse(yamlText));
  const spells = new Map<
    string,
    { readonly title: string; readonly description: string }
  >();
  for (const [id, raw] of Object.entries(parsed.spells)) {
    const entry = CopyEntrySchema.safeParse(raw);
    if (entry.success) {
      spells.set(id, entry.data);
    }
  }
  return spells;
}

function matchLiteralSpells(catalog: string): MatchedSpell[] {
  return [...catalog.matchAll(SPELL_LINE)].map((match) => {
    const [, id, title, description, icon] = match;
    if (
      id === undefined ||
      title === undefined ||
      description === undefined ||
      icon === undefined
    ) {
      throw new Error("spell line without all four parts");
    }
    return {
      index: match.index,
      spell: {
        id,
        title: javaString(title),
        description: javaString(description),
        icon: javaString(icon),
      },
    };
  });
}

function matchCopySpells(
  catalog: string,
  copy: AdvancementsCopyCatalog,
): MatchedSpell[] {
  return [...catalog.matchAll(SPELL_COPY_LINE)].map((match) => {
    const [, id, titleMethod, descriptionMethod, icon] = match;
    if (
      id === undefined ||
      titleMethod === undefined ||
      descriptionMethod === undefined ||
      icon === undefined
    ) {
      throw new Error("spell copy line without all four parts");
    }
    const expectedPrefix = `spells${capitalize(id)}`;
    if (
      titleMethod !== `${expectedPrefix}Title` ||
      descriptionMethod !== `${expectedPrefix}Description`
    ) {
      throw new Error(
        `spell "${id}" references mismatched copy methods ${titleMethod}/${descriptionMethod}`,
      );
    }
    const entry = copy.get(id);
    if (entry === undefined) {
      throw new Error(
        `advancements.yml missing spells.${id}.title/description`,
      );
    }
    return {
      index: match.index,
      spell: {
        id,
        title: entry.title,
        description: entry.description,
        icon: javaString(icon),
      },
    };
  });
}

/** Every `spell(out, "<id>", new Copy(...))` line, in Catalog order. */
export function spellAdvancements(
  catalog: string,
  copy?: AdvancementsCopyCatalog,
): SpellAdvancement[] {
  const matched = [
    ...matchLiteralSpells(catalog),
    ...(copy === undefined ? [] : matchCopySpells(catalog, copy)),
  ].toSorted((a, b) => a.index - b.index);
  const spells = matched.map((item) => item.spell);
  const calls = [...catalog.matchAll(SPELL_CALL)].length;
  if (calls !== spells.length) {
    throw new Error(
      `Catalog has ${String(calls)} spell(...) calls but ${String(spells.length)} match ` +
        'spell(out, "<id>", new Copy("<title>", "<description>", "<icon>"))',
    );
  }
  const ids = new Set(spells.map((spell) => spell.id));
  if (ids.size !== spells.length) {
    throw new Error("Catalog names a spell twice");
  }
  return spells;
}

/** The advancement file for one spell, as Minecraft reads it. */
export function render(spell: SpellAdvancement): string {
  const advancement = {
    parent: "thestorm:d_spells",
    display: {
      icon: { id: spell.icon },
      title: spell.title,
      description: spell.description,
      frame: "task",
      show_toast: true,
      announce_to_chat: true,
    },
    criteria: { done: { trigger: "minecraft:impossible" } },
    sends_telemetry_event: false,
  };
  return `${JSON.stringify(advancement, undefined, 2)}\n`;
}

/** Spell files in the folder that the Catalog no longer names. */
async function stale(expected: ReadonlyMap<string, string>): Promise<string[]> {
  const names = await readdir(FOLDER);
  return names.filter(
    (name) =>
      name.endsWith(".json") && !HAND_WRITTEN.has(name) && !expected.has(name),
  );
}

/** Spell files whose bytes differ from what the Catalog renders, with that rendering. */
async function differing(
  expected: ReadonlyMap<string, string>,
): Promise<(readonly [string, string])[]> {
  const files: (readonly [string, string])[] = [];
  for (const [name, content] of expected) {
    const file = Bun.file(path.join(FOLDER, name));
    const current = (await file.exists()) ? await file.text() : undefined;
    if (current !== content) {
      files.push([name, content]);
    }
  }
  return files;
}

async function main(check: boolean): Promise<number> {
  const copy = parseAdvancementsCopy(await Bun.file(COPY_CATALOG).text());
  const sources = await Promise.all(
    SPELL_BUILDERS.map(async (file) => Bun.file(file).text()),
  );
  const spells = spellAdvancements(sources.join("\n"), copy);
  const expected = new Map(
    spells.map((spell) => [`${spell.id}.json`, render(spell)]),
  );
  const extra = await stale(expected);
  const changed = await differing(expected);
  if (check) {
    const problems = [
      ...extra.map((name) => `${name} has no spell(...) line in the Catalog`),
      ...changed.map(([name]) => `${name} differs from the Catalog`),
    ];
    if (problems.length > 0) {
      console.error(
        `${problems.join("\n")}\nRun: bun run --cwd packages/the-storm advancements:spells`,
      );
      return 1;
    }
  } else {
    await Promise.all(extra.map((name) => rm(path.join(FOLDER, name))));
    await Promise.all(
      changed.map(([name, content]) =>
        Bun.write(path.join(FOLDER, name), content),
      ),
    );
  }
  process.stdout.write(
    `${String(spells.length)} spell advancements ${check ? "match" : "written from"} the Catalog\n`,
  );
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.includes("--check"));
}
