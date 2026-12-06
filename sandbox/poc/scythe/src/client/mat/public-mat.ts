import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";

export function pawnSection(
  turn: Pick<
    ViewerGameState["turn"],
    | "activeSeat"
    | "selectedSectionIndex"
    | "overlapPriorSeat"
    | "overlapPriorSectionIndex"
  >,
  player: Pick<ViewerPlayerState, "seatIndex" | "lastSectionIndex">,
): number | "factory" | null {
  if (
    turn.activeSeat === player.seatIndex &&
    turn.selectedSectionIndex !== null
  )
    return turn.selectedSectionIndex;
  if (
    turn.overlapPriorSeat === player.seatIndex &&
    turn.overlapPriorSectionIndex !== null
  )
    return turn.overlapPriorSectionIndex;
  return player.lastSectionIndex === -1 ? "factory" : player.lastSectionIndex;
}
