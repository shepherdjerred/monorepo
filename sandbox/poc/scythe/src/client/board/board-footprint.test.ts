import { expect, it } from "vitest";
import { projectGameState } from "#engine/core/projection.ts";
import { HOME_BASE_BY_FACTION, TUNNEL_HEX_IDS } from "#engine/data/board.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import { draftFootprint, destinationColor } from "./board-footprint.ts";
import { reachableForDraft, type BoardDecision } from "./board-decisions.ts";

it("shows inactive homes only for legal Wayfare moves and occupied destinations", () => {
  const initial = createInitialGameState({
    seed: 11,
    config: {
      playerCount: 2,
      hotseatMode: false,
      enableCoinAuction: false,
      allowSimultaneousOverlap: false,
      banBrokenCombos: true,
    },
    seats: [
      { displayName: "Crimea", faction: "crimea", playerMat: "industrial" },
      { displayName: "Saxony", faction: "saxony", playerMat: "engineering" },
    ],
  });
  const state = projectGameState(
    {
      ...initial,
      turn: { ...initial.turn, selectedSectionIndex: 2 },
    },
    0,
  );
  const input: BoardDecision = {
    state,
    activeSeat: 0,
    selectedUnitId: "u_0_char",
    moving: true,
    picker: null,
    pendingMoveSteps: [],
    pendingCarriedWorkerIds: [],
    pendingCarriedResourceIds: [],
  };
  const inactive = HOME_BASE_BY_FACTION.nordic;
  expect(draftFootprint(input).has(inactive)).toBe(false);
  const wayfare: BoardDecision = {
    ...input,
    state: {
      ...state,
      players: state.players.map((p) =>
        p.faction === "crimea"
          ? { ...p, unlockedMechAbilities: ["wayfare"] }
          : p,
      ),
    },
  };
  expect(draftFootprint(wayfare).has(inactive)).toBe(true);
  expect(reachableForDraft(wayfare).has(HOME_BASE_BY_FACTION.saxony)).toBe(
    false,
  );
  expect(
    draftFootprint({ ...wayfare, selectedUnitId: "u_0_w0" }).has(inactive),
  ).toBe(false);
  const occupied = {
    ...wayfare,
    selectedUnitId: null,
    pendingMoveSteps: [
      {
        unitId: "u_0_char",
        toHexId: inactive,
        carriedWorkerIds: [],
        carriedResourceIds: [],
      },
    ],
  };
  expect(draftFootprint(occupied).has(inactive)).toBe(true);
  expect(draftFootprint(occupied).has(HOME_BASE_BY_FACTION.crimea)).toBe(true);
});

it("highlights all six printed tunnels on a legal move and keeps combat destinations distinct", () => {
  const dest = {
    hexId: "hex_3_4",
    path: [],
    steps: 1,
    triggersCombat: false,
    retreatsEnemyWorkers: 0,
  };
  for (const id of TUNNEL_HEX_IDS) {
    expect(destinationColor({ ...dest, hexId: id })).toBe("#ffcf4f");
    expect(destinationColor({ ...dest, hexId: id, triggersCombat: true })).toBe(
      "#ff6454",
    );
  }
  expect(destinationColor(dest)).not.toBe("#ffcf4f");
});
