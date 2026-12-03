import path from "node:path";
import { describe, expect, test } from "vitest";
import type {
  ChampionTipsFile,
  OutputTip,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";
import { createTipsSource } from "#src/components/champions/tips/files.ts";
import {
  TIPS_SHOWN,
  championTipsModel,
  laneOfRole,
  matchupTipsModel,
  tipsKeyOf,
} from "#src/components/champions/tips/model.ts";

const GENERATED = path.resolve(
  import.meta.dirname,
  "../../../../../data/src/tips/generated",
);

const AHRI = 103;
const SYNDRA = 134;
const hash = "a".repeat(64);

function tip(id: string, hidden = false): OutputTip {
  return {
    id,
    text: `Tip ${id}.`,
    refs: [],
    pWrong: 0,
    ...(hidden ? { hidden: true as const } : {}),
  };
}

function file(
  champion: string,
  parts: Pick<ChampionTipsFile, "general" | "matchups">,
): ChampionTipsFile {
  return {
    schemaVersion: 1,
    champion,
    patch: "16.23.1",
    model: "m",
    promptVersion: "tips-4",
    ...parts,
  };
}

/** Ahri has seven middle tips and five into Syndra; Syndra has no general set. */
const files = new Map<string, ChampionTipsFile>([
  [
    "Ahri",
    file("Ahri", {
      general: [
        {
          lane: "middle",
          inputHash: hash,
          tips: ["a", "b", "c", "d", "e"].map((id) => tip(id)),
          combos: [],
        },
      ],
      matchups: [
        {
          lane: "middle",
          opponent: "Syndra",
          inputHash: hash,
          tips: [tip("f"), tip("g"), tip("h")],
          comboRefs: [],
        },
      ],
    }),
  ],
  [
    "Syndra",
    file("Syndra", {
      general: [],
      matchups: [
        {
          lane: "middle",
          opponent: "Ahri",
          inputHash: hash,
          tips: [tip("i"), tip("j"), tip("l"), tip("k", true)],
          comboRefs: [],
        },
      ],
    }),
  ],
]);

const source = (key: string) => Promise.resolve(files.get(key) ?? null);

describe("lanes and keys", () => {
  test("a role is the lane the tips files name", () => {
    expect(laneOfRole("MIDDLE")).toBe("middle");
    expect(laneOfRole("BOTTOM")).toBe("adc");
    expect(laneOfRole("UTILITY")).toBe("support");
  });

  test("a champion is read by its Data Dragon key", () => {
    expect(tipsKeyOf(AHRI)).toBe("Ahri");
    expect(tipsKeyOf(62)).toBe("MonkeyKing");
    expect(() => tipsKeyOf(-1)).toThrow("not in the registry");
  });
});

describe("the champion page's tips", () => {
  test("show the first three and name how many there are in all", async () => {
    const model = await championTipsModel({
      source,
      championId: AHRI,
      championName: "Ahri",
      role: "MIDDLE",
    });
    expect(model?.heading).toBe("Playing Ahri in mid");
    expect(model?.shown.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(model?.more.map((t) => t.id)).toEqual(["d", "e"]);
    expect(model?.allLabel).toBe("See all 5 tips");
    expect(TIPS_SHOWN).toBe(3);
  });

  test("have no link to more when everything is shown", async () => {
    const three = new Map(files).set(
      "Ahri",
      file("Ahri", {
        general: [
          {
            lane: "middle",
            inputHash: hash,
            tips: [tip("a"), tip("b"), tip("c")],
            combos: [],
          },
        ],
        matchups: [],
      }),
    );
    const model = await championTipsModel({
      source: (key) => Promise.resolve(three.get(key) ?? null),
      championId: AHRI,
      championName: "Ahri",
      role: "MIDDLE",
    });
    expect(model?.more).toEqual([]);
    expect(model?.allLabel).toBeNull();
  });

  test("are left out for a lane the champion has no set for, or no file", async () => {
    for (const [championId, role] of [
      [AHRI, "TOP"],
      [SYNDRA, "MIDDLE"],
      [1, "MIDDLE"],
    ] as const) {
      expect(
        await championTipsModel({
          source,
          championId,
          championName: "Anyone",
          role,
        }),
      ).toBeNull();
    }
  });
});

describe("the matchup page's tips", () => {
  const ahri = { id: AHRI, name: "Ahri" };
  const syndra = { id: SYNDRA, name: "Syndra" };

  test("hold this side's tips and the other side's, hidden tips left out", async () => {
    const model = await matchupTipsModel({
      source,
      champion: ahri,
      opponent: syndra,
      role: "MIDDLE",
    });
    expect(model?.tips?.map((t) => t.id)).toEqual(["f", "g", "h"]);
    expect(model?.reverse).toEqual({
      label: "Playing Syndra into Ahri",
      championKey: "Syndra",
      tips: [tip("i"), tip("j"), tip("l")],
    });
  });

  test("keep the other side when this side has none, and leave the page empty when neither does", async () => {
    const flipped = await matchupTipsModel({
      source,
      champion: syndra,
      opponent: ahri,
      role: "MIDDLE",
    });
    expect(flipped?.tips?.map((t) => t.id)).toEqual(["i", "j", "l"]);
    const reverseOnly = await matchupTipsModel({
      source: (key) =>
        Promise.resolve(key === "Ahri" ? (files.get("Ahri") ?? null) : null),
      champion: syndra,
      opponent: ahri,
      role: "MIDDLE",
    });
    expect(reverseOnly?.tips).toBeNull();
    expect(reverseOnly?.reverse?.label).toBe("Playing Ahri into Syndra");
    expect(
      await matchupTipsModel({
        source,
        champion: ahri,
        opponent: syndra,
        role: "TOP",
      }),
    ).toBeNull();
  });
});

describe("the committed tips files", () => {
  const committed = createTipsSource(GENERATED);

  test("give Ahri's middle page and her matchup into Syndra their tips", async () => {
    const page = await championTipsModel({
      source: committed,
      championId: AHRI,
      championName: "Ahri",
      role: "MIDDLE",
    });
    expect(page?.shown).toHaveLength(TIPS_SHOWN);
    const matchup = await matchupTipsModel({
      source: committed,
      champion: { id: AHRI, name: "Ahri" },
      opponent: { id: SYNDRA, name: "Syndra" },
      role: "MIDDLE",
    });
    expect(matchup?.tips?.length).toBeGreaterThan(0);
    expect(matchup?.reverse?.tips.length).toBeGreaterThan(0);
  });

  test("a champion with no file has no tips", async () => {
    expect(await committed("Nobody")).toBeNull();
  });
});
