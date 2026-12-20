import { describe, expect, it } from "vitest";
import {
  parseAdvancementsCopy,
  render,
  spellAdvancements,
} from "./spell-advancements.ts";

const catalog = `
    spell(out, "mark", new Copy("A Pokemon Center", "Cast Mark.", "minecraft:compass"));
    spell(
        out,
        "chainlightning",
        new Copy("Thunderbolt \\"Zap\\"", "Cast Chain Lightning.", "minecraft:iron_chain"));
`;

describe("spellAdvancements", () => {
  it("reads one-line and wrapped spell lines with escapes", () => {
    expect(spellAdvancements(catalog)).toEqual([
      {
        id: "mark",
        title: "A Pokemon Center",
        description: "Cast Mark.",
        icon: "minecraft:compass",
      },
      {
        id: "chainlightning",
        title: 'Thunderbolt "Zap"',
        description: "Cast Chain Lightning.",
        icon: "minecraft:iron_chain",
      },
    ]);
  });

  it("refuses a spell line it cannot read", () => {
    const odd = `${catalog}\n    spell(out, "ward", copyOf("Protect"));\n`;
    expect(() => spellAdvancements(odd)).toThrow(
      /3 spell\(\.\.\.\) calls but 2/,
    );
  });

  it("refuses a spell named twice", () => {
    expect(() => spellAdvancements(`${catalog}${catalog}`)).toThrow(/twice/);
  });

  it("reads extracted AdvancementsCopy spell lines via advancements.yml", () => {
    const copyCatalog = parseAdvancementsCopy(`
spells:
  root:
    title: "Spells"
    description: "Spells you have cast."
  mark:
    title: "A Pokemon Center"
    description: "Cast Mark."
`);
    const extracted = `
    spell(
        out,
        "mark",
        new Copy(
            AdvancementsCopy.spellsMarkTitle(),
            AdvancementsCopy.spellsMarkDescription(),
            "minecraft:compass"));
`;
    expect(spellAdvancements(extracted, copyCatalog)).toEqual([
      {
        id: "mark",
        title: "A Pokemon Center",
        description: "Cast Mark.",
        icon: "minecraft:compass",
      },
    ]);
  });
});

describe("render", () => {
  it("writes the datapack's advancement shape", () => {
    expect(
      render({
        id: "thunderclap",
        title: "Boomburst",
        description: "Cast Thunderclap.",
        icon: "minecraft:breeze_rod",
      }),
    ).toBe(`{
  "parent": "thestorm:d_spells",
  "display": {
    "icon": {
      "id": "minecraft:breeze_rod"
    },
    "title": "Boomburst",
    "description": "Cast Thunderclap.",
    "frame": "task",
    "show_toast": true,
    "announce_to_chat": true
  },
  "criteria": {
    "done": {
      "trigger": "minecraft:impossible"
    }
  },
  "sends_telemetry_event": false
}
`);
  });
});
