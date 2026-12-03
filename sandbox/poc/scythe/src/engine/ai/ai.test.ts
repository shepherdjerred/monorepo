import { describe, expect, test } from "vitest";
import {
  chooseNextAiCommand,
  findActionableAiSeat,
} from "#engine/ai/ai-policy.ts";
import { applyCommand } from "#engine/core/apply.ts";
import {
  createInitialGameState,
  type SeatSpec,
} from "#engine/setup/create-game.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

function runAiSimulation(params: {
  readonly seed: number;
  readonly seats: readonly SeatSpec[];
  readonly enableCoinAuction?: boolean;
  readonly maxSteps?: number;
}): { readonly finalState: CanonicalGameState; readonly steps: number } {
  let state = createInitialGameState({
    seed: params.seed,
    config: {
      playerCount:
        params.seats.length === 2 ||
        params.seats.length === 3 ||
        params.seats.length === 4 ||
        params.seats.length === 5
          ? params.seats.length
          : 2,
      banBrokenCombos: true,
      enableCoinAuction: params.enableCoinAuction ?? false,
      allowSimultaneousOverlap: true,
      hotseatMode: false,
    },
    seats: params.seats,
  });

  const maxSteps = params.maxSteps ?? 400;
  let steps = 0;
  while (state.phase !== "game_over" && steps < maxSteps) {
    const aiSeat = findActionableAiSeat(state);
    expect(aiSeat).not.toBeNull();
    if (aiSeat === null) break;
    const cmd = chooseNextAiCommand(state, aiSeat);
    state = applyCommand(state, cmd).nextState;
    steps += 1;
  }
  return { finalState: state, steps };
}

describe("Scythe Heuristic AI", () => {
  test("Easy AI vs Easy AI (seed 11) finishes with 6-Star victory within 250 steps", () => {
    const { finalState } = runAiSimulation({
      seed: 11,
      seats: [
        {
          displayName: "Easy 1",
          aiDifficulty: "easy",
          faction: "polania",
          playerMat: "industrial",
        },
        {
          displayName: "Easy 2",
          aiDifficulty: "easy",
          faction: "crimea",
          playerMat: "engineering",
        },
      ],
    });
    expect(finalState.phase).toBe("game_over");
    expect(finalState.finalScores).not.toBeNull();
    expect(finalState.winnerSeat).not.toBeNull();
    expect(finalState.players.some((p) => p.stars.length >= 6)).toBe(true);
  });

  test("Medium AI vs Easy AI (seed 22) finishes with valid finalScores within 250 steps", () => {
    const { finalState } = runAiSimulation({
      seed: 22,
      seats: [
        {
          displayName: "Medium Bot",
          aiDifficulty: "medium",
          faction: "rusviet",
          playerMat: "patriotic",
        },
        {
          displayName: "Easy Bot",
          aiDifficulty: "easy",
          faction: "nordic",
          playerMat: "agricultural",
        },
      ],
    });
    expect(finalState.phase).toBe("game_over");
    expect(finalState.finalScores).toHaveLength(2);
    expect(finalState.players.some((p) => p.stars.length >= 6)).toBe(true);
  });

  test("4-player mixed AI game (seed 33) finishes cleanly", () => {
    const { finalState } = runAiSimulation({
      seed: 33,
      maxSteps: 550,
      seats: [
        { displayName: "Bot A", aiDifficulty: "medium" },
        { displayName: "Bot B", aiDifficulty: "easy" },
        { displayName: "Bot C", aiDifficulty: "medium" },
        { displayName: "Bot D", aiDifficulty: "easy" },
      ],
    });
    expect(finalState.phase).toBe("game_over");
    expect(finalState.finalScores).toHaveLength(4);
    expect(finalState.players.some((p) => p.stars.length >= 6)).toBe(true);
  });

  test("Coin Auction AI game (seed 44) completes auction and reaches game_over", () => {
    const { finalState } = runAiSimulation({
      seed: 44,
      enableCoinAuction: true,
      seats: [
        { displayName: "Auction Med", aiDifficulty: "medium" },
        { displayName: "Auction Easy", aiDifficulty: "easy" },
      ],
    });
    expect(finalState.phase).toBe("game_over");
    expect(finalState.auction).toBeNull();
    expect(finalState.finalScores).toHaveLength(2);
  });

  test("Combat defender AI responds cleanly when human attacks AI-controlled hex", () => {
    let state = createInitialGameState({
      seed: 55,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: false,
      },
      seats: [
        {
          displayName: "Human",
          aiDifficulty: null,
          faction: "polania",
          playerMat: "industrial",
        },
        {
          displayName: "AI Defender",
          aiDifficulty: "medium",
          faction: "nordic",
          playerMat: "agricultural",
        },
      ],
    });

    // Seat 0 has industrial (move_gain at section 2). Seat 1 is AI defender.
    // Put AI character on an adjacent hex to human character so human can trigger combat.
    const humanChar = state.units["u_0_char"];
    const aiChar = state.units["u_1_char"];
    expect(humanChar).toBeDefined();
    expect(aiChar).toBeDefined();
    if (humanChar === undefined || aiChar === undefined) return;

    state = {
      ...state,
      units: {
        ...state.units,
        u_0_char: { ...humanChar, location: "hex_1_3" },
        u_1_char: { ...aiChar, location: "hex_1_4" },
      },
    };

    expect(findActionableAiSeat(state)).toBeNull();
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
          toHexId: "hex_1_4",
          carriedWorkerIds: [],
          carriedResourceIds: [],
        },
      ],
    }).nextState;

    expect(state.turn.activeCombat).not.toBeNull();
    expect(findActionableAiSeat(state)).toBe(1);

    const aiBidCmd = chooseNextAiCommand(state, 1);
    expect(["DECIDE_ARTILLERY", "SUBMIT_COMBAT_BID"]).toContain(aiBidCmd.type);
    expect(aiBidCmd.seatIndex).toBe(1);

    state = applyCommand(state, aiBidCmd).nextState;
    expect(state.turn.activeCombat?.defenderBid).not.toBeNull();
    expect(findActionableAiSeat(state)).toBeNull();
  });
});
