import { describe, expect, it } from "vitest";
import { scoreStructureBonusCount } from "#engine/data/structure-bonuses.ts";
import {
  computeFinalScores,
  evaluateStructureBonusCount,
} from "#engine/rules/scoring.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import type { StructureBonusId } from "#engine/types/effects.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";
import {
  CanonicalGameStateSchema,
  StoredGameConfigSchema,
  toEngineConfig,
} from "#server/repo-types.ts";

function boardWithStructures(
  id: StructureBonusId,
  sites: string[],
): CanonicalGameState {
  const state = createInitialGameState({
    seed: 42,
    seats: [
      { displayName: "Anna", faction: "polania", playerMat: "industrial" },
      { displayName: "Gunter", faction: "saxony", playerMat: "engineering" },
    ],
    config: {
      playerCount: 2,
      banBrokenCombos: false,
      enableCoinAuction: false,
      allowSimultaneousOverlap: false,
      hotseatMode: true,
    },
  });
  let index = 0;
  const structures = Object.values(state.structures).map((structure) => {
    const location =
      structure.ownerSeat === 0 ? (sites[index++] ?? null) : null;
    return [structure.id, { ...structure, location }];
  });
  return {
    ...state,
    structureBonusId: id,
    structures: Object.fromEntries(structures),
  };
}

function payout(state: CanonicalGameState): number | undefined {
  return computeFinalScores(state).scores.find((p) => p.seatIndex === 0)
    ?.structureBonusScore;
}

describe("printed structure bonuses", () => {
  const expectations: readonly [StructureBonusId, readonly number[]][] = [
    ["adjacent_tunnels", [0, 2, 4, 4, 6, 6, 9]],
    ["adjacent_lakes", [0, 2, 4, 4, 6, 6, 9, 9]],
    ["adjacent_encounters", [0, 2, 4, 4, 6, 6, 9, 9]],
    ["on_tunnels", [0, 2, 4, 6, 6]],
    ["inline_structures", [0, 2, 4, 6, 9]],
    ["on_farms_tundras", [0, 2, 4, 6, 9]],
  ];
  it.each(expectations)("awards each printed payout on %s", (id, coins) => {
    expect(
      coins.map((_, count) => scoreStructureBonusCount(id, count, true)),
    ).toEqual(coins);
    expect(scoreStructureBonusCount(id, 12, true)).toBe(coins.at(-1));
  });

  it("does not bridge an empty space when scoring the longest row", () => {
    const state = boardWithStructures("inline_structures", [
      "hex_1_1",
      "hex_2_1",
      "hex_4_1",
      "hex_6_1",
    ]);
    expect(evaluateStructureBonusCount(state, 0)).toBe(2);
    expect(payout(state)).toBe(4);
    const connected = boardWithStructures("inline_structures", [
      "hex_1_1",
      "hex_2_1",
      "hex_3_1",
      "hex_4_1",
    ]);
    expect(payout(connected)).toBe(9);
  });

  it("scores four occupied printed tunnels at six coins", () => {
    const state = boardWithStructures("on_tunnels", [
      "hex_2_3",
      "hex_2_5",
      "hex_3_2",
      "hex_5_3",
    ]);
    expect(evaluateStructureBonusCount(state, 0)).toBe(4);
    expect(payout(state)).toBe(6);
  });

  it("retains the scoring schedule and gap handling of a stored game", () => {
    const state = boardWithStructures("inline_structures", [
      "hex_1_1",
      "hex_2_1",
      "hex_4_1",
      "hex_6_1",
    ]);
    const { printedStructureBonuses, ...config } = state.config;
    expect(printedStructureBonuses).toBe(true);
    expect(
      toEngineConfig(StoredGameConfigSchema.parse(config))
        .printedStructureBonuses,
    ).toBe(false);
    const legacy = CanonicalGameStateSchema.parse({ ...state, config });
    expect(legacy.config.printedStructureBonuses).toBe(false);
    expect(evaluateStructureBonusCount(legacy, 0)).toBe(4);
    expect(payout(legacy)).toBe(9);
    expect(scoreStructureBonusCount("on_tunnels", 4, false)).toBe(9);
  });
});
