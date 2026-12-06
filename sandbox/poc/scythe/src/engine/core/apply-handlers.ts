import {
  executeBottomBuild,
  executeBottomDeploy,
  executeBottomEnlist,
  executeBottomRewards,
  executeBottomFactoryMove,
  executeBottomUpgrade,
} from "#engine/actions/bottom-row.ts";
import {
  drawEncounterForHex,
  executeClaimFactoryCard,
  executeClaimObjective,
  executeEncounterChoice,
  executeTopFactoryCard,
} from "#engine/actions/special.ts";
import {
  executeTopBolster,
  executeTopMoveOrGain,
  executeTopProduce,
  executeTopTrade,
} from "#engine/actions/top-row.ts";
import {
  decideArtillery,
  openCombatOnHex,
  submitCombatBid,
} from "#engine/combat/combat.ts";
import { canHandOffOverlap } from "#engine/core/overlap.ts";
import { getPlayer, replacePlayer } from "#engine/rules/helpers.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { LedgerDelta, UndoBarrierReason } from "#engine/types/ledger.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

export type StepOutcome = {
  readonly nextState: CanonicalGameState;
  readonly undoBarrier: UndoBarrierReason | null;
};

type BottomCommand = Extract<
  ScytheCommand,
  {
    readonly type:
      | "BOTTOM_UPGRADE"
      | "BOTTOM_DEPLOY"
      | "BOTTOM_BUILD"
      | "BOTTOM_REWARDS_ONLY"
      | "BOTTOM_ENLIST"
      | "BOTTOM_FACTORY_MOVE";
  }
>;

function requireNumericSection(sectionIndex: number | "factory"): number {
  if (typeof sectionIndex !== "number") {
    throw new TypeError("Requires regular Player Mat section 0..3");
  }
  return sectionIndex;
}

function assertActiveSeat(
  state: CanonicalGameState,
  seatIndex: number,
  msg: string,
): void {
  if (seatIndex !== state.turn.activeSeat) throw new Error(msg);
}

export function advanceTurnToNextPlayer(
  state: CanonicalGameState,
  deltas: LedgerDelta[],
  finishedSection: number | "factory" | null,
): CanonicalGameState {
  const prevSeat = state.turn.activeSeat;
  const prevPlayer = getPlayer(state, prevSeat);
  const nextSeat = (prevSeat + 1) % state.players.length;
  const nextRound =
    nextSeat === 0 ? state.turn.roundNumber + 1 : state.turn.roundNumber;

  const updatedPrev = replacePlayer(state, {
    ...prevPlayer,
    lastSectionIndex: finishedSection === "factory" ? -1 : finishedSection,
    coercionUsedThisTurn: false,
  });

  deltas.push({
    kind: "turn",
    seatIndex: nextSeat,
    description: `Turn passed to ${getPlayer(updatedPrev, nextSeat).displayName}`,
  });

  return {
    ...updatedPrev,
    turn: {
      ...updatedPrev.turn,
      roundNumber: nextRound,
      activeSeat: nextSeat,
      forcedWorkerRetreat: false,
      overlapPriorForcedWorkerRetreat: false,
      selectedSectionIndex: null,
      topRowCompleted: false,
      bottomRowCompleted: false,
      pendingCombats: [],
      activeCombat: null,
      pendingEncounter: null,
      pendingFactoryClaim: false,
      overlapPriorSeat: null,
      overlapPriorSectionIndex: null,
      overlapPriorBottomDone: false,
      overlapNextActionTaken: false,
      lastTurnStartSeq: updatedPrev.seq + 1,
      lastUndoBarrierSeq: updatedPrev.seq + 1,
      lastUndoableActionLabel: null,
      undoBlockedReason: null,
    },
  };
}

function resolvePostTopTriggers(
  state: CanonicalGameState,
  triggers: {
    readonly pendingCombats: readonly string[];
    readonly pendingEncounterHex: string | null;
    readonly pendingFactoryClaim: boolean;
  },
  deltas: LedgerDelta[],
): StepOutcome {
  let next: CanonicalGameState = {
    ...state,
    turn: {
      ...state.turn,
      topRowCompleted: true,
      pendingCombats: triggers.pendingCombats,
      pendingEncounter: null,
      pendingFactoryClaim: triggers.pendingFactoryClaim,
    },
  };
  if (triggers.pendingCombats.length === 1) {
    const hexId = triggers.pendingCombats[0];
    if (hexId !== undefined) {
      next = openCombatOnHex(next, next.turn.activeSeat, hexId, deltas);
    }
    return { nextState: next, undoBarrier: "COMBAT_STARTED" };
  }
  if (triggers.pendingCombats.length > 1) {
    return { nextState: next, undoBarrier: "COMBAT_STARTED" };
  }
  if (triggers.pendingEncounterHex !== null) {
    next = drawEncounterForHex(
      next,
      next.turn.activeSeat,
      triggers.pendingEncounterHex,
      deltas,
    );
    return { nextState: next, undoBarrier: "ENCOUNTER_DRAWN" };
  }
  return triggers.pendingFactoryClaim
    ? { nextState: next, undoBarrier: "FACTORY_CARDS_INSPECTED" }
    : { nextState: next, undoBarrier: null };
}

function advancePostCombatOrEncounter(
  state: CanonicalGameState,
  deltas: LedgerDelta[],
): StepOutcome {
  if (state.turn.activeCombat !== null) {
    return { nextState: state, undoBarrier: null };
  }
  if (state.turn.pendingCombats.length === 1) {
    const hexId = state.turn.pendingCombats[0];
    if (hexId !== undefined) {
      return {
        nextState: openCombatOnHex(state, state.turn.activeSeat, hexId, deltas),
        undoBarrier: "COMBAT_STARTED",
      };
    }
  }
  if (state.turn.pendingCombats.length > 1) {
    return { nextState: state, undoBarrier: null };
  }
  const charUnit = Object.values(state.units).find(
    (u) =>
      u.ownerSeat === state.turn.activeSeat &&
      u.kind === "character" &&
      u.location !== null,
  );
  if (
    charUnit?.location !== null &&
    charUnit?.location !== undefined &&
    state.encounterTokens.includes(charUnit.location) &&
    state.turn.pendingEncounter === null
  ) {
    return {
      nextState: drawEncounterForHex(
        state,
        state.turn.activeSeat,
        charUnit.location,
        deltas,
      ),
      undoBarrier: "ENCOUNTER_DRAWN",
    };
  }
  return { nextState: state, undoBarrier: null };
}

function closePriorOverlap(
  state: CanonicalGameState,
  priorSeat: number,
): CanonicalGameState {
  const prior = getPlayer(state, priorSeat);
  const updatedPrior = replacePlayer(state, {
    ...prior,
    lastSectionIndex:
      typeof state.turn.overlapPriorSectionIndex === "number"
        ? state.turn.overlapPriorSectionIndex
        : prior.lastSectionIndex,
    coercionUsedThisTurn: false,
  });
  return {
    ...updatedPrior,
    turn: {
      ...updatedPrior.turn,
      overlapPriorSeat: null,
      overlapPriorSectionIndex: null,
      overlapPriorBottomDone: false,
      overlapNextActionTaken: false,
    },
  };
}

export function extractBottomCommand(
  command: ScytheCommand,
): BottomCommand | null {
  return command.type === "BOTTOM_UPGRADE" ||
    command.type === "BOTTOM_DEPLOY" ||
    command.type === "BOTTOM_BUILD" ||
    command.type === "BOTTOM_ENLIST" ||
    command.type === "BOTTOM_REWARDS_ONLY" ||
    command.type === "BOTTOM_FACTORY_MOVE"
    ? command
    : null;
}

function applyStandardBottom(
  state: CanonicalGameState,
  command: Exclude<BottomCommand, { readonly type: "BOTTOM_FACTORY_MOVE" }>,
  sectionIndex: number,
  deltas: LedgerDelta[],
): CanonicalGameState {
  switch (command.type) {
    case "BOTTOM_REWARDS_ONLY":
      return executeBottomRewards(state, command, sectionIndex, deltas);
    case "BOTTOM_UPGRADE":
      return executeBottomUpgrade(
        state,
        command.seatIndex,
        { sectionIndex, command },
        deltas,
      );
    case "BOTTOM_DEPLOY":
      return executeBottomDeploy(
        state,
        command.seatIndex,
        { sectionIndex, command },
        deltas,
      );
    case "BOTTOM_BUILD":
      return executeBottomBuild(
        state,
        command.seatIndex,
        { sectionIndex, command },
        deltas,
      );
    case "BOTTOM_ENLIST":
      return executeBottomEnlist(
        state,
        command.seatIndex,
        { sectionIndex, command },
        deltas,
      );
  }
}

export function handleBottomCommand(
  state: CanonicalGameState,
  command: BottomCommand,
  sectionIndex: number | "factory",
  deltas: LedgerDelta[],
): StepOutcome {
  if (command.type === "BOTTOM_FACTORY_MOVE") {
    if (sectionIndex !== "factory") {
      throw new Error("Factory move requires Factory section");
    }
    const res = executeBottomFactoryMove(
      state,
      command.seatIndex,
      command,
      deltas,
    );
    const trig = resolvePostTopTriggers(
      {
        ...res.nextState,
        turn: { ...res.nextState.turn, bottomRowCompleted: true },
      },
      res,
      deltas,
    );
    return { nextState: trig.nextState, undoBarrier: trig.undoBarrier };
  }

  const numericSec = requireNumericSection(sectionIndex);
  const next = applyStandardBottom(state, command, numericSec, deltas);
  if (state.turn.overlapPriorSeat === command.seatIndex) {
    return {
      nextState: closePriorOverlap(next, command.seatIndex),
      undoBarrier: "TURN_ENDED",
    };
  }
  const drewCombatCard = deltas.some(
    (d) => d.kind === "combat_card" && (d.amount ?? 0) > 0,
  );
  return {
    nextState: {
      ...next,
      turn: { ...next.turn, bottomRowCompleted: true },
    },
    undoBarrier: drewCombatCard ? "COMBAT_CARD_DRAWN" : null,
  };
}

export function handleInterruptCommand(
  state: CanonicalGameState,
  command: ScytheCommand,
  deltas: LedgerDelta[],
): StepOutcome | null {
  if (command.type === "CLAIM_OBJECTIVE") {
    return {
      nextState: executeClaimObjective(
        state,
        command.seatIndex,
        command.objectiveId,
        deltas,
      ),
      undoBarrier: "OBJECTIVE_CLAIMED",
    };
  }
  if (command.type === "SELECT_COMBAT_HEX") {
    assertActiveSeat(
      state,
      command.seatIndex,
      "Only attacker chooses next combat hex",
    );
    if (!state.turn.pendingCombats.includes(command.hexId)) {
      throw new Error(`No pending combat on ${command.hexId}`);
    }
    return {
      nextState: openCombatOnHex(
        state,
        command.seatIndex,
        command.hexId,
        deltas,
      ),
      undoBarrier: "COMBAT_STARTED",
    };
  }
  if (command.type === "DECIDE_ARTILLERY") {
    return {
      nextState: decideArtillery(
        state,
        command.seatIndex,
        command.useArtillery,
        deltas,
      ),
      undoBarrier: "COMBAT_STARTED",
    };
  }
  if (command.type === "SUBMIT_COMBAT_BID") {
    const resolved = submitCombatBid(
      state,
      command.seatIndex,
      { powerDial: command.powerDial, combatCardIds: command.combatCardIds },
      deltas,
    );
    const post = advancePostCombatOrEncounter(resolved, deltas);
    return {
      nextState: post.nextState,
      undoBarrier: post.undoBarrier ?? "COMBAT_STARTED",
    };
  }
  if (
    command.type === "RESOLVE_ENCOUNTER" ||
    command.type === "FINISH_ENCOUNTER"
  ) {
    assertActiveSeat(
      state,
      command.seatIndex,
      "Only active player can resolve encounter",
    );
    const res = executeEncounterChoice(
      state,
      command.seatIndex,
      command,
      deltas,
    );
    const post = res.encounterFinished
      ? advancePostCombatOrEncounter(res.nextState, deltas)
      : { nextState: res.nextState, undoBarrier: null };
    return { nextState: post.nextState, undoBarrier: "ENCOUNTER_DRAWN" };
  }
  if (command.type === "CLAIM_FACTORY_CARD") {
    assertActiveSeat(
      state,
      command.seatIndex,
      "Only active player can claim Factory card",
    );
    return {
      nextState: executeClaimFactoryCard(
        state,
        command.seatIndex,
        command.factoryCardId,
        deltas,
      ),
      undoBarrier: "FACTORY_CARDS_INSPECTED",
    };
  }
  return null;
}

export function handleOverlapHandoffOrPrior(
  state: CanonicalGameState,
  command: ScytheCommand,
  deltas: LedgerDelta[],
): StepOutcome | null {
  if (command.type === "HAND_OFF_OVERLAP") {
    if (
      command.seatIndex !== state.turn.activeSeat ||
      !canHandOffOverlap(state)
    ) {
      throw new Error("Cannot hand off simultaneous turn overlap right now");
    }
    const nextSeat = (state.turn.activeSeat + 1) % state.players.length;
    const nextRound =
      nextSeat === 0 ? state.turn.roundNumber + 1 : state.turn.roundNumber;
    deltas.push({
      kind: "turn",
      seatIndex: nextSeat,
      description: `Simultaneous overlap handed off to ${getPlayer(state, nextSeat).displayName}`,
    });
    return {
      nextState: {
        ...state,
        turn: {
          ...state.turn,
          roundNumber: nextRound,
          overlapPriorSeat: state.turn.activeSeat,
          overlapPriorSectionIndex:
            typeof state.turn.selectedSectionIndex === "number"
              ? state.turn.selectedSectionIndex
              : null,
          overlapPriorBottomDone: false,
          overlapNextActionTaken: false,
          activeSeat: nextSeat,
          forcedWorkerRetreat: false,
          overlapPriorForcedWorkerRetreat:
            state.turn.forcedWorkerRetreat === true,
          selectedSectionIndex: null,
          topRowCompleted: false,
          bottomRowCompleted: false,
          lastTurnStartSeq: state.seq + 1,
          lastUndoBarrierSeq: state.seq + 1,
          lastUndoableActionLabel: null,
        },
      },
      undoBarrier: "OVERLAP_HANDED_OFF",
    };
  }

  if (
    state.turn.overlapPriorSeat === command.seatIndex &&
    !state.turn.overlapPriorBottomDone
  ) {
    if (command.type === "END_TURN") {
      return {
        nextState: closePriorOverlap(state, command.seatIndex),
        undoBarrier: "TURN_ENDED",
      };
    }
    const bottomCmd = extractBottomCommand(command);
    if (bottomCmd !== null && state.turn.overlapPriorSectionIndex !== null) {
      return handleBottomCommand(
        state,
        bottomCmd,
        state.turn.overlapPriorSectionIndex,
        deltas,
      );
    }
    throw new Error(
      "Overlapped prior player may only finish or skip Bottom-Row",
    );
  }
  return null;
}

export function handleTopRowCommand(
  state: CanonicalGameState,
  command: ScytheCommand,
  sectionIndex: number | "factory",
  deltas: LedgerDelta[],
): StepOutcome {
  if (command.type === "TOP_MOVE") {
    const res = executeTopMoveOrGain(
      state,
      command.seatIndex,
      { sectionIndex: requireNumericSection(sectionIndex), command },
      deltas,
    );
    return resolvePostTopTriggers(res.nextState, res, deltas);
  }
  if (command.type === "TOP_BOLSTER") {
    const next = executeTopBolster(
      state,
      command.seatIndex,
      { sectionIndex: requireNumericSection(sectionIndex), command },
      deltas,
    );
    return {
      nextState: { ...next, turn: { ...next.turn, topRowCompleted: true } },
      undoBarrier:
        command.choice === "combat_card" ? "COMBAT_CARD_DRAWN" : null,
    };
  }
  if (command.type === "TOP_TRADE") {
    const next = executeTopTrade(
      state,
      command.seatIndex,
      { sectionIndex: requireNumericSection(sectionIndex), command },
      deltas,
    );
    return {
      nextState: { ...next, turn: { ...next.turn, topRowCompleted: true } },
      undoBarrier: null,
    };
  }
  if (command.type === "TOP_PRODUCE") {
    const next = executeTopProduce(
      state,
      command.seatIndex,
      { sectionIndex: requireNumericSection(sectionIndex), command },
      deltas,
    );
    return {
      nextState: { ...next, turn: { ...next.turn, topRowCompleted: true } },
      undoBarrier: null,
    };
  }
  if (command.type === "TOP_FACTORY") {
    if (sectionIndex !== "factory")
      throw new Error("Must choose Factory section");
    const next = executeTopFactoryCard(
      state,
      command.seatIndex,
      command,
      deltas,
    );
    const drewCard = deltas.some(
      (d) => d.kind === "combat_card" && (d.amount ?? 0) > 0,
    );
    return {
      nextState: { ...next, turn: { ...next.turn, topRowCompleted: true } },
      undoBarrier: drewCard ? "COMBAT_CARD_DRAWN" : null,
    };
  }
  throw new Error(`Must execute or skip Top-Row before ${command.type}`);
}
