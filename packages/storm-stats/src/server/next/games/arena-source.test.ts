import { describe, expect, test } from "vitest";
import {
  ARENAS_FILE,
  buildArenaCatalog,
  parseClassXp,
  parseColosseum,
  parseSurvival,
} from "./arena-source.ts";

const at = (x: number, y: number, z: number) => ({ x, y, z });

function zone(id: string, minY: number, maxY: number) {
  return {
    id,
    name: id,
    emeralds: 0,
    requires: [],
    areas: [{ min: at(0, minY, 0), max: at(9, maxY, 9) }],
    entrance: null,
    spawns: null,
    safePoints: null,
    purchaseSigns: null,
    gate: null,
    stations: null,
    resources: null,
    defenses: null,
  };
}

function survival(id: string, extra: object = {}) {
  return {
    enabled: true,
    entityCap: 1,
    lobbyGuide: null,
    lobbyArea: null,
    expedition: { area: { min: at(50, 0, 50), max: at(60, 99, 60) } },
    planeWorkbench: null,
    bossObjective: null,
    routes: null,
    arena: { id, name: id, maxPlayers: 4 },
    zones: [zone("above", 80, 99), zone("under", 0, 70)],
    machines: [
      { type: "FOOD", block: at(1, 90, 1), interactions: null },
      // On the expedition's island, so not on the plan.
      { type: "RUNEFORGE", block: at(55, 70, 55), interactions: null },
    ],
    planeParts: [{ id: "wing", name: "Wing", block: at(2, 10, 2) }],
    boxSites: [{ id: "box", zone: "above", block: at(3, 90, 3), beacon: null }],
    ...extra,
  };
}

const classXp = "public enum SurvivalClass {\n  FIGHTER(0),\n  MEDIC(500);\n}";
const classes = {
  recipes: null,
  legendaries: null,
  classes: [
    { role: "MEDIC", passive: "p", ability: "Heal.", specializations: null },
  ],
};

function parse(settlement: object, rustworks = survival("rustworks")) {
  return parseSurvival({
    settlement: JSON.stringify(settlement),
    rustworks: JSON.stringify(rustworks),
    classXp,
  });
}

describe("the arena catalog", () => {
  test("lays out districts, what is in them and the class XP", () => {
    const data = parse(survival("settlement", classes));
    expect(data.survivalClasses).toEqual([
      { id: "medic", name: "Medic", ability: "Heal.", unlocksAt: 500 },
    ]);
    const [settlement] = data.survival;
    expect(settlement?.zones.map((z) => z.areas[0]?.below)).toEqual([
      false,
      true,
    ]);
    expect(settlement?.markers.map((m) => [m.kind, m.zone])).toEqual([
      ["box", "above"],
      ["food", "above"],
      ["part", "under"],
    ]);
  });

  test("fails on a shape it doesn't know", () => {
    expect(() =>
      parse(survival("settlement", { ...classes, towers: [] })),
    ).toThrow();
    expect(() => parse(survival("rustworks", classes))).toThrow(
      'Expected the arena "settlement"',
    );
    expect(() =>
      parse(
        survival("settlement", {
          ...classes,
          planeParts: [{ id: "lost", name: "Lost", block: at(30, 0, 30) }],
        }),
      ),
    ).toThrow("No district holds the block");
    expect(() => parseClassXp("enum SurvivalClass { FIGHTER;")).toThrow();
  });

  test("names each boss wave and refuses an unknown boss", () => {
    const files = {
      arena: "{ id: colosseum, name: The Colosseum, maxPlayers: 4 }",
      waves:
        "{ bosses: { king: { name: The King } }, waves: [{ from: 1, boss: null }, { from: 10, boss: king }] }",
      rewards:
        "{ rewards: { vault: { milestones: [{ wave: 10, crystals: 5 }] } } }",
      classes: "{ classes: { knight: { name: Knight } } }",
    };
    expect(parseColosseum(files).bosses).toEqual([
      { wave: 10, name: "The King" },
    ]);
    expect(() =>
      parseColosseum({
        ...files,
        waves: "{ bosses: {}, waves: [{ from: 10, boss: king }] }",
      }),
    ).toThrow('unknown boss "king"');
  });

  test("the committed copy matches the server's files", async () => {
    // Out of date? Run `bun src/server/next/games/generate-catalog.ts`.
    await expect(Bun.file(ARENAS_FILE).json()).resolves.toEqual(
      await buildArenaCatalog(),
    );
  });
});
