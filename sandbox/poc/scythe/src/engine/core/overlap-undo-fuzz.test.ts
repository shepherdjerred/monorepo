import { describe, expect, it } from "vitest";
import { applyCommand } from "#engine/core/apply.ts";
import { canHandOffOverlap } from "#engine/core/overlap.ts";
import { createPrngState, nextPrngInt } from "#engine/core/prng.ts";
import { projectGameState } from "#engine/core/projection.ts";
import {
  computeUndoTargetSeq,
  replayCommands,
  type LedgerCommandRecord,
} from "#engine/core/replay.ts";
import { assertConservationInvariants } from "#engine/rules/invariants.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

function must<T>(val: T | undefined, label = "value"): T {
  if (val === undefined) throw new Error(`Missing ${label}`);
  return val;
}

function makeTwoPlayerState(
  options?: Partial<{
    readonly enableCoinAuction: boolean;
    readonly allowSimultaneousOverlap: boolean;
    readonly banBrokenCombos: boolean;
  }>,
): {
  readonly input: Parameters<typeof createInitialGameState>[0];
  readonly state: CanonicalGameState;
} {
  const input: Parameters<typeof createInitialGameState>[0] = {
    seed: 2026,
    config: {
      playerCount: 2,
      banBrokenCombos: options?.banBrokenCombos ?? true,
      enableCoinAuction: options?.enableCoinAuction ?? false,
      allowSimultaneousOverlap: options?.allowSimultaneousOverlap ?? true,
      hotseatMode: false,
    },
    seats: [
      { displayName: "P1", faction: "polania", playerMat: "industrial" },
      { displayName: "P2", faction: "saxony", playerMat: "engineering" },
    ],
  };
  return { input, state: createInitialGameState(input) };
}

describe("auction, async combat, simultaneous overlap, undo barriers & fuzz replay", () => {
  it("rejects banned combos when enabled and supports Belanger coin auction", () => {
    expect(() =>
      createInitialGameState({
        seed: 1,
        config: {
          playerCount: 2,
          banBrokenCombos: true,
          enableCoinAuction: false,
          allowSimultaneousOverlap: false,
          hotseatMode: false,
        },
        seats: [
          { displayName: "P1", faction: "rusviet", playerMat: "industrial" },
          { displayName: "P2", faction: "polania", playerMat: "engineering" },
        ],
      }),
    ).toThrow(/banned/i);

    const { state: start } = makeTwoPlayerState({ enableCoinAuction: true });
    expect(start.phase).toBe("auction");
    let state = applyCommand(start, {
      type: "PLACE_AUCTION_BID",
      seatIndex: 0,
      comboIndex: 0,
      bidAmount: 3,
    }).nextState;
    state = applyCommand(state, {
      type: "PLACE_AUCTION_BID",
      seatIndex: 1,
      comboIndex: 0,
      bidAmount: 4,
    }).nextState;
    expect(state.auction?.currentBidderSeat).toBe(0);
    state = applyCommand(state, {
      type: "PLACE_AUCTION_BID",
      seatIndex: 0,
      comboIndex: 1,
      bidAmount: 0,
    }).nextState;
    expect(state.phase).toBe("playing");
    assertConservationInvariants(state);
  });

  it("handles async sealed combat out-of-order with redaction, tie-to-attacker, consolation card, and worker retreat", () => {
    const { state: base } = makeTwoPlayerState();
    // hex_2_3 (Mountain) -> hex_3_3 (Forest) has NO river between them
    const setupCombat: CanonicalGameState = {
      ...base,
      units: {
        ...base.units,
        u_1_char: { ...must(base.units["u_1_char"]), location: "hex_3_3" },
        u_1_w0: { ...must(base.units["u_1_w0"]), location: "hex_3_3" },
        u_0_char: { ...must(base.units["u_0_char"]), location: "hex_2_3" },
      },
    };
    let state = applyCommand(setupCombat, {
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
          toHexId: "hex_3_3",
          carriedWorkerIds: [],
          carriedResourceIds: [],
        },
      ],
    }).nextState;

    expect(state.turn.activeCombat?.stage).toBe("sealed_bid");

    // Defender (seat 1) submits bid FIRST asynchronously!
    const defCardsBefore = must(state.players[1]).combatCardIds.length;
    state = applyCommand(state, {
      type: "SUBMIT_COMBAT_BID",
      seatIndex: 1,
      powerDial: 1,
      combatCardIds: [must(must(state.players[1]).combatCardIds[0])],
    }).nextState;

    const viewForAttacker = projectGameState(state, 0);
    expect(viewForAttacker.turn.activeCombat?.defenderBidStatus).toBe("locked");
    expect(viewForAttacker.turn.activeCombat?.myBid).toBeNull();

    // Attacker (seat 0) submits matching total -> tie goes to attacker
    const attCardId = must(must(state.players[0]).combatCardIds[0]);
    state = applyCommand(state, {
      type: "SUBMIT_COMBAT_BID",
      seatIndex: 0,
      powerDial: 2,
      combatCardIds: [attCardId],
    }).nextState;

    expect(state.turn.activeCombat).toBeNull();
    expect(state.turn.forcedWorkerRetreat).toBe(true);
    // Loser spent 1 card and gained 1 consolation card (because powerDial >= 1)
    expect(must(state.players[1]).combatCardIds.length).toBe(defCardsBefore);
    // Polania without Camaraderie loses 1 popularity for forcing Saxony's worker to retreat
    expect(must(state.players[0]).popularity).toBe(1);
    assertConservationInvariants(state);
  });
});

describe("faction combat edge cases", () => {
  it("enforces Rusviet People's Army (Worker required) and Polania Camaraderie (combat-only)", () => {
    const start = createInitialGameState({
      seed: 42,
      config: {
        playerCount: 2,
        banBrokenCombos: false,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Polania", faction: "polania", playerMat: "industrial" },
        {
          displayName: "Rusviet",
          faction: "rusviet",
          playerMat: "engineering",
        },
      ],
    });
    // Case A: Polania WITH Camaraderie still loses Popularity when pushing an unprotected enemy Worker
    const withUnprotectedWorker: CanonicalGameState = {
      ...start,
      players: start.players.map((p) =>
        p.seatIndex === 0
          ? { ...p, popularity: 5, unlockedMechAbilities: ["camaraderie"] }
          : p,
      ),
      units: {
        ...start.units,
        u_0_char: { ...must(start.units["u_0_char"]), location: "hex_2_3" },
        u_1_w0: { ...must(start.units["u_1_w0"]), location: "hex_3_3" },
      },
    };
    let s1 = applyCommand(withUnprotectedWorker, {
      type: "CHOOSE_SECTION",
      seatIndex: 0,
      sectionIndex: 2,
    }).nextState;
    s1 = applyCommand(s1, {
      type: "TOP_MOVE",
      seatIndex: 0,
      mode: "move",
      steps: [
        {
          unitId: "u_0_char",
          toHexId: "hex_3_3",
          carriedWorkerIds: [],
          carriedResourceIds: [],
        },
      ],
    }).nextState;
    expect(must(s1.players[0]).popularity).toBe(4);
    expect(s1.turn.forcedWorkerRetreat).toBe(true);

    // Case B: Rusviet WITH People's Army cannot play extra Combat Card without a Worker on the combat hex
    const extraCards = start.combatDrawPile.slice(0, 4);
    const combatNoWorker: CanonicalGameState = {
      ...start,
      combatDrawPile: start.combatDrawPile.slice(4),
      players: start.players.map((p) =>
        p.seatIndex === 1
          ? {
              ...p,
              unlockedMechAbilities: ["peoples_army"],
              combatCardIds: [...p.combatCardIds, ...extraCards],
            }
          : p,
      ),
      turn: {
        ...start.turn,
        activeCombat: {
          hexId: "hex_3_3",
          attackerSeat: 0,
          defenderSeat: 1,
          attackerUnitCount: 1,
          defenderUnitCount: 1,
          stage: "sealed_bid",
          autoAbilitiesApplied: true,
          artilleryResolved: true,
          attackerBid: null,
          defenderBid: null,
        },
      },
    };
    const rusCards = must(combatNoWorker.players[1]).combatCardIds;
    expect(() =>
      applyCommand(combatNoWorker, {
        type: "SUBMIT_COMBAT_BID",
        seatIndex: 1,
        powerDial: 0,
        combatCardIds: rusCards.slice(0, 2),
      }),
    ).toThrow(/Invalid combat cards/);

    // With a Rusviet Worker on hex_3_3, 2 Combat Cards (1 unit + 1 People's Army) IS allowed!
    const combatWithWorker: CanonicalGameState = {
      ...combatNoWorker,
      units: {
        ...combatNoWorker.units,
        u_1_w0: {
          ...must(combatNoWorker.units["u_1_w0"]),
          location: "hex_3_3",
        },
      },
    };
    const submitted = applyCommand(combatWithWorker, {
      type: "SUBMIT_COMBAT_BID",
      seatIndex: 1,
      powerDial: 0,
      combatCardIds: rusCards.slice(0, 2),
    }).nextState;
    expect(submitted.turn.activeCombat?.defenderBid?.combatCardIds.length).toBe(
      2,
    );
  });
});

describe("simultaneous overlap, undo barriers & fuzz replay", () => {
  it("enforces Simultaneous Turn Overlap isolation, Recruit payouts, and In-Turn Undo barriers + Replay", () => {
    const { input, state: start } = makeTwoPlayerState();
    const ledger: LedgerCommandRecord[] = [];
    let state = start;

    const pushCmd = (command: ScytheCommand) => {
      const res = applyCommand(state, command);
      state = res.nextState;
      ledger.push({ seq: state.seq, command, undoBarrier: res.undoBarrier });
      return res;
    };

    pushCmd({ type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 });
    pushCmd({ type: "TOP_BOLSTER", seatIndex: 0, choice: "power" });
    // Default mode is step-by-step undo (rolls back last safe command)
    expect(computeUndoTargetSeq(state, ledger, "step")).toBe(1);
    expect(computeUndoTargetSeq(state, ledger, "turn")).toBe(0);

    const stepTargetSeq = computeUndoTargetSeq(state, ledger, "step");
    state = replayCommands(input, ledger, stepTargetSeq);
    ledger.length = ledger.length - 1;
    expect(state.seq).toBe(1);
    expect(state.turn.topRowCompleted).toBe(false);

    const turnTargetSeq = computeUndoTargetSeq(state, ledger, "turn");
    state = replayCommands(input, ledger, turnTargetSeq);
    ledger.length = 0;
    expect(state.seq).toBe(0);

    pushCmd({ type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 });
    pushCmd({ type: "TOP_BOLSTER", seatIndex: 0, choice: "combat_card" });
    expect(() => computeUndoTargetSeq(state, ledger, "step")).toThrow(
      /Undo blocked/,
    );
    expect(() => computeUndoTargetSeq(state, ledger, "turn")).toThrow(
      /Undo blocked/,
    );

    expect(canHandOffOverlap(state)).toBe(true);
    pushCmd({ type: "HAND_OFF_OVERLAP", seatIndex: 0 });
    expect(state.turn.activeSeat).toBe(1);
    expect(state.turn.overlapPriorSeat).toBe(0);

    // Seat 1 is Saxony + Engineering (move_gain is sectionIndex 3)
    pushCmd({ type: "CHOOSE_SECTION", seatIndex: 1, sectionIndex: 3 });
    expect(() =>
      applyCommand(state, {
        type: "TOP_MOVE",
        seatIndex: 1,
        mode: "move",
        steps: [
          {
            unitId: "u_1_char",
            toHexId: "hex_1_3",
            carriedWorkerIds: [],
            carriedResourceIds: [],
          },
        ],
      }),
    ).toThrow(/occupied/i);

    pushCmd({ type: "TOP_MOVE", seatIndex: 1, mode: "gain_coin", steps: [] });
    expect(() =>
      applyCommand(state, { type: "END_TURN", seatIndex: 1 }),
    ).toThrow(/Bottom-Row/i);

    pushCmd({ type: "END_TURN", seatIndex: 0 });
    expect(state.turn.overlapPriorSeat).toBeNull();
    pushCmd({ type: "END_TURN", seatIndex: 1 });
    expect(state.turn.activeSeat).toBe(0);

    const replayed = replayCommands(input, ledger);
    expect(replayed).toEqual(state);
    assertConservationInvariants(replayed);
  });

  it("survives randomized multi-turn fuzzing with conservation invariants & deterministic replay", () => {
    const { input, state: start } = makeTwoPlayerState();
    let state = start;
    let rng = createPrngState(777);
    const ledger: LedgerCommandRecord[] = [];

    for (let step = 0; step < 30; step++) {
      if (state.phase === "game_over") break;
      const seat = state.turn.activeSeat;
      const player = must(state.players[seat]);
      const validSections = ([0, 1, 2, 3] as const).filter(
        (idx) =>
          player.faction === "rusviet" || player.lastSectionIndex !== idx,
      );
      const roll = nextPrngInt(rng, 0, validSections.length - 1);
      rng = roll.nextPrng;
      const sec = must(validSections[roll.value]);

      const c1: ScytheCommand = {
        type: "CHOOSE_SECTION",
        seatIndex: seat,
        sectionIndex: sec,
      };
      state = applyCommand(state, c1).nextState;
      ledger.push({ seq: state.seq, command: c1, undoBarrier: null });
      assertConservationInvariants(state);

      const c2: ScytheCommand = { type: "SKIP_TOP_ROW", seatIndex: seat };
      state = applyCommand(state, c2).nextState;
      ledger.push({ seq: state.seq, command: c2, undoBarrier: null });
      assertConservationInvariants(state);

      const c3: ScytheCommand = { type: "END_TURN", seatIndex: seat };
      state = applyCommand(state, c3).nextState;
      ledger.push({ seq: state.seq, command: c3, undoBarrier: "TURN_ENDED" });
      assertConservationInvariants(state);
    }

    const replayed = replayCommands(input, ledger);
    expect(replayed).toEqual(state);
  });

  it("enforces barrier waterline across encounter -> safe bottom-row and blocks objective undo", () => {
    const { input, state: base } = makeTwoPlayerState();
    const seeded: CanonicalGameState = {
      ...base,
      encounterTokens: [...base.encounterTokens, "hex_0_4"],
      encounterDrawPile: [
        1,
        ...base.encounterDrawPile.filter((id) => id !== 1),
      ],
      players: base.players.map((p) =>
        p.seatIndex === 0 ? { ...p, coins: 20, power: 10 } : p,
      ),
      resources: {
        r_wood_0: { id: "r_wood_0", type: "wood", hexId: "hex_0_4" },
        r_wood_1: { id: "r_wood_1", type: "wood", hexId: "hex_0_4" },
        r_wood_2: { id: "r_wood_2", type: "wood", hexId: "hex_0_4" },
      },
      units: {
        ...base.units,
        u_0_w0: { ...must(base.units["u_0_w0"]), location: "hex_0_4" },
      },
    };
    const ledger: LedgerCommandRecord[] = [];
    let state = seeded;
    const push = (command: ScytheCommand) => {
      const res = applyCommand(state, command);
      state = res.nextState;
      ledger.push({ seq: state.seq, command, undoBarrier: res.undoBarrier });
      return res;
    };
    const replayFrom = (targetSeq: number) => {
      let cur = seeded;
      for (const rec of ledger) {
        if (rec.seq > targetSeq) break;
        cur = applyCommand(cur, rec.command).nextState;
      }
      return cur;
    };

    // Move onto encounter -> Encounter drawn raises barrier waterline
    push({ type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 2 });
    const encRes = push({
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
    });
    expect(encRes.undoBarrier).toBe("ENCOUNTER_DRAWN");
    expect(() => computeUndoTargetSeq(state, ledger, "step")).toThrow(
      /Undo blocked/,
    );

    push({
      type: "RESOLVE_ENCOUNTER",
      seatIndex: 0,
      optionIndex: 0,
      paidResourceIds: [],
      paidCombatCardIds: [],
      finishPolaniaEncounter: true,
    });
    expect(() => computeUndoTargetSeq(state, ledger, "step")).toThrow(
      /Undo blocked/,
    );

    // Execute a safe Bottom-Row Build AFTER the encounter; can undo just this Build!
    const buildRes = push({
      type: "BOTTOM_BUILD",
      seatIndex: 0,
      paidResourceIds: ["r_wood_0", "r_wood_1", "r_wood_2"],
      useCoercion: false,
      structureKind: "mill",
      targetHexId: "hex_0_4",
    });
    expect(buildRes.undoBarrier).toBeNull();
    expect(state.turn.bottomRowCompleted).toBe(true);
    expect(state.turn.activeSeat).toBe(0);
    const seqAfterBuildUndo = computeUndoTargetSeq(state, ledger, "step");
    expect(seqAfterBuildUndo).toBe(3);

    state = replayFrom(seqAfterBuildUndo);
    ledger.length = seqAfterBuildUndo;
    expect(state.turn.bottomRowCompleted).toBe(false);
    // Cannot undo past the Encounter barrier
    expect(() => computeUndoTargetSeq(state, ledger, "step")).toThrow(
      /Undo blocked/,
    );
    expect(replayCommands(input, [], 0).seq).toBe(0);

    // Objective claim raises OBJECTIVE_CLAIMED barrier
    const wealthId = must(state.players[0]).secretObjectiveIds[0];
    if (wealthId !== undefined) {
      const objState: CanonicalGameState = {
        ...state,
        players: state.players.map((p) =>
          p.seatIndex === 0 ? { ...p, secretObjectiveIds: [12] } : p,
        ),
      };
      const objRes = applyCommand(objState, {
        type: "CLAIM_OBJECTIVE",
        seatIndex: 0,
        objectiveId: 12,
      });
      expect(objRes.undoBarrier).toBe("OBJECTIVE_CLAIMED");
    }
  });
});
