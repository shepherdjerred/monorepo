import {
  advanceTurnToNextPlayer,
  extractBottomCommand,
  handleBottomCommand,
  handleInterruptCommand,
  handleOverlapHandoffOrPrior,
  handleTopRowCommand,
  type StepOutcome,
} from "#engine/core/apply-handlers.ts";
import { assertOverlapCommandAllowed } from "#engine/core/overlap.ts";
import { getPlayer } from "#engine/rules/helpers.ts";
import { computeFinalScores } from "#engine/rules/scoring.ts";
import { hasAnyPlayerReachedSixStars } from "#engine/rules/stars.ts";
import { applyAuctionBid } from "#engine/setup/auction.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ApplyResult,
  LedgerDelta,
  UndoBarrierReason,
} from "#engine/types/ledger.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

const COMMAND_LABELS: Readonly<Record<ScytheCommand["type"], string>> = {
  CHOOSE_SECTION: "Column Choice",
  TOP_MOVE: "Move Units",
  TOP_BOLSTER: "Bolster Power",
  TOP_TRADE: "Trade",
  TOP_PRODUCE: "Produce",
  TOP_FACTORY: "Factory Action",
  SKIP_TOP_ROW: "Skip Top-Row",
  BOTTOM_UPGRADE: "Upgrade",
  BOTTOM_DEPLOY: "Deploy Mech",
  BOTTOM_BUILD: "Build Structure",
  BOTTOM_ENLIST: "Enlist Recruit",
  BOTTOM_REWARDS_ONLY: "Take bottom rewards",
  BOTTOM_FACTORY_MOVE: "Factory Move",
  PLACE_AUCTION_BID: "Auction Bid",
  SELECT_COMBAT_HEX: "Select Combat",
  DECIDE_ARTILLERY: "Artillery",
  SUBMIT_COMBAT_BID: "Combat Bid",
  RESOLVE_ENCOUNTER: "Encounter",
  FINISH_ENCOUNTER: "Finish encounter",
  CLAIM_FACTORY_CARD: "Claim Factory",
  HAND_OFF_OVERLAP: "Hand Off Overlap",
  END_TURN: "End Turn",
  CLAIM_OBJECTIVE: "Claim Objective",
};

function describeUndoableCommand(command: ScytheCommand): string {
  return command.type === "TOP_MOVE" && command.mode === "gain_coin"
    ? "Gain Coins"
    : COMMAND_LABELS[command.type];
}

function barrierToReadableReason(barrier: UndoBarrierReason): string {
  switch (barrier) {
    case "ENCOUNTER_DRAWN":
      return "Encounter card drawn";
    case "COMBAT_CARD_DRAWN":
      return "Combat card drawn";
    case "COMBAT_STARTED":
      return "Combat started";
    case "FACTORY_CARDS_INSPECTED":
      return "Factory cards revealed";
    case "OBJECTIVE_CLAIMED":
      return "Secret objective revealed";
    case "SIXTH_STAR_PLACED":
      return "Game ended on 6th star";
    case "OVERLAP_HANDED_OFF":
      return "Turn overlap handed off";
    case "TURN_ENDED":
      return "Turn already ended";
    case "AUCTION_ACTION":
      return "Auction bid locked";
  }
}

function checkImmediateGameOver(state: CanonicalGameState): CanonicalGameState {
  if (!hasAnyPlayerReachedSixStars(state)) {
    return state;
  }
  const { scores, winnerSeat } = computeFinalScores(state);
  return {
    ...state,
    phase: "game_over",
    finalScores: scores,
    winnerSeat,
    turn: {
      ...state.turn,
      activeCombat: null,
      pendingCombats: [],
      pendingEncounter: null,
      pendingFactoryClaim: false,
      undoBlockedReason: "Game over",
    },
  };
}

function validateSectionChoice(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: 0 | 1 | 2 | 3 | "factory",
): void {
  const player = getPlayer(state, seatIndex);
  if (sectionIndex === "factory" && player.factoryCardId === null) {
    throw new Error("Cannot select Factory section without a Factory card");
  }
  const normalized = sectionIndex === "factory" ? -1 : sectionIndex;
  if (
    player.faction !== "rusviet" &&
    player.lastSectionIndex !== null &&
    player.lastSectionIndex === normalized
  ) {
    throw new Error("Cannot choose the same Player Mat section consecutively");
  }
}

function assertNoPendingInterrupts(state: CanonicalGameState): void {
  if (
    state.turn.activeCombat !== null ||
    state.turn.pendingCombats.length > 0 ||
    state.turn.pendingEncounter !== null ||
    state.turn.pendingFactoryClaim
  ) {
    throw new Error(
      "Must resolve pending combat, encounter, or factory claim first",
    );
  }
}

function executePlayingCommand(
  state: CanonicalGameState,
  command: ScytheCommand,
  deltas: LedgerDelta[],
): StepOutcome {
  assertOverlapCommandAllowed(state, command);

  const interrupt = handleInterruptCommand(state, command, deltas);
  if (interrupt !== null) return interrupt;

  const overlap = handleOverlapHandoffOrPrior(state, command, deltas);
  if (overlap !== null) return overlap;

  if (command.seatIndex !== state.turn.activeSeat) {
    throw new Error(
      `Not seat ${String(command.seatIndex)}'s turn (active: ${String(state.turn.activeSeat)})`,
    );
  }
  assertNoPendingInterrupts(state);

  if (command.type === "CHOOSE_SECTION") {
    if (state.turn.selectedSectionIndex !== null) {
      throw new Error("Section already chosen for this turn");
    }
    validateSectionChoice(state, command.seatIndex, command.sectionIndex);
    return {
      nextState: {
        ...state,
        turn: { ...state.turn, selectedSectionIndex: command.sectionIndex },
      },
      undoBarrier: null,
    };
  }

  const sectionIndex = state.turn.selectedSectionIndex;
  if (sectionIndex === null) {
    throw new Error("Must choose a Player Mat section first");
  }
  if (command.type === "SKIP_TOP_ROW") {
    if (state.turn.topRowCompleted) {
      throw new Error("Top-row already completed");
    }
    return {
      nextState: {
        ...state,
        turn: { ...state.turn, topRowCompleted: true },
      },
      undoBarrier: null,
    };
  }
  if (!state.turn.topRowCompleted) {
    return handleTopRowCommand(state, command, sectionIndex, deltas);
  }
  if (command.type === "END_TURN") {
    return {
      nextState: advanceTurnToNextPlayer(state, deltas, sectionIndex),
      undoBarrier: "TURN_ENDED",
    };
  }
  const bottomCmd = extractBottomCommand(command);
  if (bottomCmd !== null) {
    if (state.turn.bottomRowCompleted) {
      throw new Error("Bottom-Row already completed; end turn to continue");
    }
    return handleBottomCommand(state, bottomCmd, sectionIndex, deltas);
  }
  throw new Error(`Command ${command.type} invalid in current turn phase`);
}

export function applyCommand(
  state: CanonicalGameState,
  command: ScytheCommand,
): ApplyResult<CanonicalGameState> {
  if (state.phase === "game_over") {
    throw new Error("Game is already over");
  }
  const deltas: LedgerDelta[] = [];
  let result: StepOutcome;

  if (state.phase === "auction") {
    if (command.type !== "PLACE_AUCTION_BID") {
      throw new Error("Only PLACE_AUCTION_BID allowed during auction phase");
    }
    result = {
      nextState: applyAuctionBid(state, command, deltas),
      undoBarrier: "AUCTION_ACTION",
    };
  } else {
    result = executePlayingCommand(state, command, deltas);
  }

  const incremented: CanonicalGameState = {
    ...result.nextState,
    seq: state.seq + 1,
  };
  const checked = checkImmediateGameOver(incremented);
  const barrier =
    checked.phase === "game_over" ? "SIXTH_STAR_PLACED" : result.undoBarrier;

  let finalState: CanonicalGameState;
  if (barrier === "TURN_ENDED" || barrier === "OVERLAP_HANDED_OFF") {
    finalState = checked;
  } else if (barrier === null) {
    finalState = {
      ...checked,
      turn: {
        ...checked.turn,
        lastUndoableActionLabel: describeUndoableCommand(command),
        undoBlockedReason: null,
      },
    };
  } else {
    finalState = {
      ...checked,
      turn: {
        ...checked.turn,
        lastUndoBarrierSeq: checked.seq,
        lastUndoableActionLabel: null,
        undoBlockedReason: barrierToReadableReason(barrier),
      },
    };
  }

  return {
    nextState: finalState,
    deltas,
    undoBarrier: barrier,
  };
}
