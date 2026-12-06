import type { ViewerGameState } from "#engine/types/projection.ts";

function turnSeats(state: ViewerGameState, seat: number, canControl: boolean) {
  const { turn } = state;
  const player = state.players[seat];
  const ownSeat =
    canControl &&
    state.phase === "playing" &&
    player?.aiDifficulty === null &&
    (state.config.hotseatMode || state.viewerSeat === seat);
  const isActiveSeat = ownSeat && turn.activeSeat === seat;
  const isOverlapPrior =
    ownSeat && turn.overlapPriorSeat === seat && !turn.overlapPriorBottomDone;
  const hasPendingInterrupt =
    turn.activeCombat !== null ||
    turn.pendingCombats.length > 0 ||
    turn.pendingEncounter !== null ||
    turn.pendingFactoryClaim;
  const canActiveAct = isActiveSeat && !hasPendingInterrupt;
  return { isActiveSeat, isOverlapPrior, canActiveAct };
}

/** Board and mat controls use the same public turn, seat and interruption gates. */
export function turnAvailability(
  state: ViewerGameState,
  seat: number,
  canControl: boolean,
) {
  const { turn } = state;
  const { isActiveSeat, isOverlapPrior, canActiveAct } = turnSeats(
    state,
    seat,
    canControl,
  );
  const player = state.players[seat];
  const numericSelected =
    typeof turn.selectedSectionIndex === "number"
      ? turn.selectedSectionIndex
      : null;
  const activeNumericSection = isOverlapPrior
    ? turn.overlapPriorSectionIndex
    : isActiveSeat
      ? numericSelected
      : null;
  const showBottom =
    activeNumericSection !== null &&
    (isOverlapPrior ||
      (canActiveAct && turn.topRowCompleted && !turn.bottomRowCompleted));
  const activeCanEnd =
    canActiveAct &&
    turn.topRowCompleted &&
    turn.selectedSectionIndex !== null &&
    turn.overlapPriorSeat === null;
  return {
    isActiveSeat,
    isOverlapPrior,
    canActiveAct,
    activeNumericSection,
    showBottom,
    showTop:
      canActiveAct && activeNumericSection !== null && !turn.topRowCompleted,
    canEndTurn: isOverlapPrior || activeCanEnd,
    canOverlap:
      activeCanEnd &&
      showBottom &&
      state.config.allowSimultaneousOverlap &&
      player !== undefined &&
      player.stars.length < 5,
  };
}

export type TurnAvailability = ReturnType<typeof turnAvailability>;
