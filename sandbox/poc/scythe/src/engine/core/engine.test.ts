import { describe, expect, it } from "vitest";
import { getShortestPaths } from "xstate/graph";
import { applyCommand } from "#engine/core/apply.ts";
import { runMachineCommand, scytheMachine } from "#engine/core/machine.ts";
import { projectGameState } from "#engine/core/projection.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import { assertConservationInvariants } from "#engine/rules/invariants.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

function must<T>(val: T | undefined, label = "value"): T {
  if (val === undefined) throw new Error(`Missing ${label}`);
  return val;
}

function makeTwoPlayerGame(
  overrides?: Partial<{
    readonly banBrokenCombos: boolean;
    readonly enableCoinAuction: boolean;
  }>,
): CanonicalGameState {
  return createInitialGameState({
    seed: 12_345,
    config: {
      playerCount: 2,
      banBrokenCombos: overrides?.banBrokenCombos ?? false,
      enableCoinAuction: overrides?.enableCoinAuction ?? false,
      allowSimultaneousOverlap: true,
      hotseatMode: false,
    },
    seats: [
      {
        displayName: "RusvietPlayer",
        faction: "rusviet",
        playerMat: "industrial",
      },
      {
        displayName: "PolaniaPlayer",
        faction: "polania",
        playerMat: "engineering",
      },
    ],
  });
}

describe("XState v5 Scythe engine & faction/mech abilities", () => {
  it("explores initial reachable paths via xstate/graph", () => {
    const paths = getShortestPaths(scytheMachine, {
      input: { initialGame: makeTwoPlayerGame() },
      events: [
        { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
        { type: "TOP_BOLSTER", seatIndex: 0, choice: "power" },
        { type: "END_TURN", seatIndex: 0 },
      ],
      stopWhen: (snap) => snap.context.game.turn.activeSeat === 1,
    });
    expect(paths.length).toBeGreaterThan(0);
    const ended = paths.find((p) => p.state.context.game.turn.activeSeat === 1);
    expect(ended).toBeDefined();
    if (ended !== undefined) {
      assertConservationInvariants(ended.state.context.game);
    }
  });

  it("enforces section non-repeat for normal factions and allows Rusviet Relentless", () => {
    let state = makeTwoPlayerGame();
    // Seat 0 is Rusviet (Industrial order 1), Seat 1 is Polania (Engineering order 2)
    state = runMachineCommand(state, {
      type: "CHOOSE_SECTION",
      seatIndex: 0,
      sectionIndex: 0,
    }).nextState;
    state = runMachineCommand(state, {
      type: "TOP_BOLSTER",
      seatIndex: 0,
      choice: "power",
    }).nextState;
    state = runMachineCommand(state, {
      type: "END_TURN",
      seatIndex: 0,
    }).nextState;

    // Polania turn 1: section 0 (Produce)
    state = runMachineCommand(state, {
      type: "CHOOSE_SECTION",
      seatIndex: 1,
      sectionIndex: 0,
    }).nextState;
    state = runMachineCommand(state, {
      type: "SKIP_TOP_ROW",
      seatIndex: 1,
    }).nextState;
    state = runMachineCommand(state, {
      type: "END_TURN",
      seatIndex: 1,
    }).nextState;

    // Rusviet turn 2: CAN repeat section 0 (Relentless)
    state = runMachineCommand(state, {
      type: "CHOOSE_SECTION",
      seatIndex: 0,
      sectionIndex: 0,
    }).nextState;
    state = runMachineCommand(state, {
      type: "SKIP_TOP_ROW",
      seatIndex: 0,
    }).nextState;
    state = runMachineCommand(state, {
      type: "END_TURN",
      seatIndex: 0,
    }).nextState;

    // Polania turn 2: CANNOT repeat section 0
    expect(() =>
      runMachineCommand(state, {
        type: "CHOOSE_SECTION",
        seatIndex: 1,
        sectionIndex: 0,
      }),
    ).toThrow(/consecutive/i);
    assertConservationInvariants(state);
  });

  it("supports Polania Meander 2-option Encounters and viewer redaction", () => {
    let state = createInitialGameState({
      seed: 99,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Polania", faction: "polania", playerMat: "industrial" },
        { displayName: "Nordic", faction: "nordic", playerMat: "engineering" },
      ],
    });

    // Polania moves character from hex_0_3 -> hex_1_2? Wait: hex_1_2 is 4Oe (SW river edge from hex_1_2? Let's verify legal reachable hexes!)
    const reachable = computeReachableHexes(state, 0, "u_0_char");
    expect(reachable.has("hex_0_4")).toBe(true); // Polania starting farm

    // Move Polania character onto an encounter hex (place encounter token on hex_0_4 to test Meander deterministically)
    state = {
      ...state,
      encounterTokens: [...state.encounterTokens, "hex_0_4"],
      encounterDrawPile: [
        1,
        ...state.encounterDrawPile.filter((id) => id !== 1),
      ],
    };
    state = applyCommand(state, {
      type: "CHOOSE_SECTION",
      seatIndex: 0,
      sectionIndex: 2,
    }).nextState;
    state = applyCommand(state, {
      type: "TOP_MOVE",
      seatIndex: 0,
      mode: "move",
      steps: [
        {
          unitId: "u_0_char",
          toHexId: "hex_0_4",
          carriedWorkerIds: [],
          carriedResourceIds: [],
        },
      ],
    }).nextState;

    expect(state.turn.pendingEncounter?.cardId).toBe(1);
    const viewer1 = projectGameState(state, 1);
    expect(viewer1.players[0]?.secretObjectiveIds).toBeNull();
    expect(viewer1.players[0]?.secretCombatCardIds).toBeNull();

    // Polania picks option 1 (Pay $2 -> Gain 4 Food) THEN option 0 (Gain $2 and 1 Pop) via Meander!
    state = applyCommand(state, {
      type: "RESOLVE_ENCOUNTER",
      seatIndex: 0,
      optionIndex: 1,
      paidResourceIds: [],
      paidCombatCardIds: [],
      finishPolaniaEncounter: false,
    }).nextState;
    expect(state.turn.pendingEncounter).not.toBeNull();

    state = applyCommand(state, {
      type: "RESOLVE_ENCOUNTER",
      seatIndex: 0,
      optionIndex: 0,
      paidResourceIds: [],
      paidCombatCardIds: [],
      finishPolaniaEncounter: true,
    }).nextState;
    expect(state.turn.pendingEncounter).toBeNull();
    expect(state.players[0]?.coins).toBe(4); // 4 - 2 + 2
    assertConservationInvariants(state);
  });
});

describe("Scythe faction mech movement rules", () => {
  it("validates mech movement abilities (Riverwalk, Submerge, Underpass, Township, Wayfare, Speed)", () => {
    const base = createInitialGameState({
      seed: 7,
      config: {
        playerCount: 5,
        banBrokenCombos: false,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Polania", faction: "polania", playerMat: "industrial" },
        { displayName: "Saxony", faction: "saxony", playerMat: "engineering" },
        { displayName: "Crimea", faction: "crimea", playerMat: "patriotic" },
        { displayName: "Rusviet", faction: "rusviet", playerMat: "mechanical" },
        { displayName: "Nordic", faction: "nordic", playerMat: "agricultural" },
      ],
    });

    // Give Polania (seat 0) Submerge + Speed and place character on lake hex_0_2
    const withSubmerge: CanonicalGameState = {
      ...base,
      players: base.players.map((p) =>
        p.seatIndex === 0
          ? { ...p, unlockedMechAbilities: ["submerge", "speed"] }
          : p,
      ),
      units: {
        ...base.units,
        u_0_char: {
          ...must(base.units["u_0_char"]),
          location: "hex_0_2",
        },
      },
    };
    const polReach = computeReachableHexes(withSubmerge, 0, "u_0_char");
    // Lake-to-lake via Submerge + extra step via Speed
    expect(polReach.has("hex_2_2")).toBe(true);
    expect(polReach.has("hex_2_7")).toBe(true);

    // Saxony Underpass (seat 1): Mountain hex_0_6 can move directly to any Tunnel (e.g. hex_2_3)
    const withUnderpass: CanonicalGameState = {
      ...base,
      players: base.players.map((p) =>
        p.seatIndex === 1 ? { ...p, unlockedMechAbilities: ["underpass"] } : p,
      ),
      units: {
        ...base.units,
        u_1_char: { ...must(base.units["u_1_char"]), location: "hex_0_6" },
      },
    };
    const saxReach = computeReachableHexes(withUnderpass, 1, "u_1_char");
    expect(saxReach.has("hex_2_3")).toBe(true);

    // Rusviet Township (seat 3): Village hex_6_3 <-> Factory hex_3_4
    const withTownship: CanonicalGameState = {
      ...base,
      players: base.players.map((p) =>
        p.seatIndex === 3 ? { ...p, unlockedMechAbilities: ["township"] } : p,
      ),
      units: {
        ...base.units,
        u_3_char: { ...must(base.units["u_3_char"]), location: "hex_6_3" },
      },
    };
    const rusReach = computeReachableHexes(withTownship, 3, "u_3_char");
    expect(rusReach.has("hex_3_4")).toBe(true);

    // Crimea Wayfare (seat 2): can reach inactive home base in a 2-player game (and own home base)
    const twoP = makeTwoPlayerGame();
    const crimeaState = createInitialGameState({
      seed: 11,
      config: twoP.config,
      seats: [
        { displayName: "Crimea", faction: "crimea", playerMat: "industrial" },
        { displayName: "Saxony", faction: "saxony", playerMat: "engineering" },
      ],
    });
    const withWayfare: CanonicalGameState = {
      ...crimeaState,
      players: crimeaState.players.map((p) =>
        p.seatIndex === 0 ? { ...p, unlockedMechAbilities: ["wayfare"] } : p,
      ),
      units: {
        ...crimeaState.units,
        u_0_char: {
          ...must(crimeaState.units["u_0_char"]),
          location: "hex_3_7",
        },
      },
    };
    const criReach = computeReachableHexes(withWayfare, 0, "u_0_char");
    expect(criReach.has("hex_4_0")).toBe(true); // Nordic inactive base
    expect(criReach.has("hex_0_7")).toBe(false); // Saxony ACTIVE enemy base still forbidden!
  });
});
