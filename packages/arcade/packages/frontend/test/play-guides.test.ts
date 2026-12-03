import { describe, expect, it } from "vitest";
import { FightStateSchema } from "@arcade/common/telemetry.ts";
import { brawlGuides } from "#src/games/brawl-guides.ts";
import { meleeGuides } from "#src/games/melee-guides.ts";
import {
  fighterRoster,
  getLiveGuide,
  wiiVehicleTip,
} from "#src/games/play-guides.tsx";

describe("Arcade fighter guides", () => {
  it("covers the selectable Melee and Brawl fighters and each Trainer form", () => {
    expect(fighterRoster("melee")).toHaveLength(26);
    const brawl = fighterRoster("brawl");
    expect(brawl).toHaveLength(39);
    expect(brawl.map((fighter) => fighter.name)).toEqual(
      expect.arrayContaining(["Charizard", "Ivysaur", "Squirtle"]),
    );
    for (const guide of [
      ...Object.values(meleeGuides),
      ...Object.values(brawlGuides),
    ]) {
      expect(guide.specials.every(Boolean)).toBe(true);
      expect(guide.recovery).not.toBe("");
      expect(guide.sequences).toHaveLength(2);
    }
  });

  it("uses the current human fighter for each seat, including shifts away from a starting form", () => {
    const state = FightStateSchema.parse({
      family: "fighting",
      phase: "playing",
      round: 1,
      mode: "stock",
      teams: false,
      stageId: 1,
      remainingMs: null,
      fighters: [
        { seat: 0, human: false, characterId: 39, activeCharacterId: 39 },
        { seat: 0, human: true, characterId: 14, activeCharacterId: 15 },
        { seat: 3, human: true, characterId: 72, activeCharacterId: 31 },
      ].map((fighter) => ({
        ...fighter,
        damage: null,
        stocks: null,
        score: null,
        kos: null,
        falls: null,
        selfDestructs: null,
        placement: null,
        winner: null,
      })),
    });
    expect(getLiveGuide("brawl", state, 0)).toBe(15);
    expect(getLiveGuide("brawl", state, 3)).toBe(31);
    expect(getLiveGuide("brawl", state, 1)).toBeNull();
    expect(getLiveGuide("brawl", state, null)).toBeNull();
    expect(getLiveGuide("brawl", { ...state, phase: "results" }, 0)).toBeNull();
  });
});

it("provides different driving lines for karts and both bike drift modes", () => {
  expect(wiiVehicleTip(0)).toContain("orange");
  expect(wiiVehicleTip(22)).toContain("Inside-drift");
  expect(wiiVehicleTip(18)).toContain("Outside-drift");
});
