import { describe, expect, it } from "vitest";
import { applyCommand } from "./apply.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import { planEncounterChoice } from "#engine/ai/ai-combat-encounter.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

function encounter(
  faction: "polania" | "saxony" = "polania",
): CanonicalGameState {
  const state = createInitialGameState({
    seed: 13,
    config: {
      playerCount: 2,
      banBrokenCombos: false,
      enableCoinAuction: false,
      allowSimultaneousOverlap: false,
      hotseatMode: false,
    },
    seats: [
      { displayName: "Anna", faction, playerMat: "industrial" },
      { displayName: "Olga", faction: "rusviet", playerMat: "patriotic" },
    ],
  });
  const character = state.units["u_0_char"];
  if (!character) throw new Error("Missing character");
  return {
    ...state,
    players: state.players.map((p) =>
      p.seatIndex === 0 ? { ...p, coins: 0, popularity: 0 } : p,
    ),
    encounterDrawPile: state.encounterDrawPile.filter((id) => id !== 8),
    encounterTokens: state.encounterTokens.filter((id) => id !== "hex_1_4"),
    turn: {
      ...state.turn,
      selectedSectionIndex: 2,
      topRowCompleted: true,
      pendingEncounter: { cardId: 8, hexId: "hex_1_4", chosenOptions: [] },
    },
    units: { ...state.units, u_0_char: { ...character, location: "hex_1_4" } },
  };
}
const finish = { type: "FINISH_ENCOUNTER", seatIndex: 0 } as const;
it.each([
  [3, 1, ["food", "food", "food"], 1],
  [4, 0, ["metal", "metal"], 0],
  [5, 2, ["food", "food", "metal", "metal"], 0],
  [11, 1, ["food", "food", "food"], 1],
  [23, 2, ["food", "food", "food"], 1],
] as const)(
  "resolves encounter %s option %s on the encounter territory",
  (cardId, optionIndex, goods, workers) => {
    const empty = encounter("saxony");
    const before = {
      ...empty,
      players: empty.players.map((p) => ({ ...p, coins: 5, popularity: 5 })),
      turn: {
        ...empty.turn,
        pendingEncounter: { cardId, hexId: "hex_1_4", chosenOptions: [] },
      },
    };
    const after = applyCommand(before, {
      type: "RESOLVE_ENCOUNTER",
      seatIndex: 0,
      optionIndex,
      paidResourceIds: [],
      paidCombatCardIds: [],
      finishPolaniaEncounter: true,
    }).nextState;
    const placed = Object.values(after.resources);
    expect(placed.map((r) => r.type).sort()).toEqual([...goods].sort());
    expect(placed.every((r) => r.hexId === "hex_1_4")).toBe(true);
    const newWorkers = Object.values(after.units).filter(
      (u) =>
        u.kind === "worker" &&
        u.location === "hex_1_4" &&
        before.units[u.id]?.location === null,
    );
    expect(newWorkers).toHaveLength(workers);
    expect(after.turn.pendingEncounter).toBeNull();
  },
);

const choice = (optionIndex: 0 | 1, finishPolaniaEncounter = false) => ({
  type: "RESOLVE_ENCOUNTER" as const,
  seatIndex: 0,
  optionIndex,
  paidResourceIds: [],
  paidCombatCardIds: [],
  finishPolaniaEncounter,
});

describe("optional second encounter choice", () => {
  it("allows the first reward to fund the second and uses the encounter territory for oil", () => {
    const before = encounter();
    expect(() => applyCommand(before, choice(1))).toThrow();
    const first = applyCommand(before, choice(0)).nextState;
    expect(first.turn.pendingEncounter?.chosenOptions).toEqual([0]);
    expect(() => applyCommand(first, choice(0))).toThrow(
      /same encounter option/,
    );
    const second = applyCommand(first, choice(1)).nextState;
    expect(second.players[0]?.coins).toBe(0);
    expect(
      Object.values(second.resources).filter(
        (r) => r.type === "oil" && r.hexId === "hex_1_4",
      ),
    ).toHaveLength(4);
    expect(second.turn.pendingEncounter).toBeNull();
    expect(second.encounterDiscardPile).toEqual([8]);
  });
  it("finishes with one reward and rejects a premature, out-of-seat or repeated finish", () => {
    const before = encounter();
    expect(() => applyCommand(before, finish)).toThrow();
    const first = applyCommand(before, choice(0)).nextState;
    expect(() => applyCommand(first, { ...finish, seatIndex: 1 })).toThrow();
    const ended = applyCommand(first, finish).nextState;
    expect(ended.players[0]).toEqual(first.players[0]);
    expect(ended.turn.pendingEncounter).toBeNull();
    expect(ended.encounterDiscardPile).toEqual([8]);
    expect(() => applyCommand(ended, finish)).toThrow();
    expect(() => applyCommand(encounter("saxony"), finish)).toThrow();
    expect(
      applyCommand(encounter("saxony"), choice(0)).nextState.turn
        .pendingEncounter,
    ).toBeNull();
  });
  it("lets an AI stop if its remaining options are unaffordable", () => {
    const first = applyCommand(encounter(), choice(0)).nextState;
    const broke = {
      ...first,
      players: first.players.map((p) => ({ ...p, coins: 0, popularity: 0 })),
    };
    expect(planEncounterChoice(broke, 0, "medium")).toEqual(finish);
  });
});
