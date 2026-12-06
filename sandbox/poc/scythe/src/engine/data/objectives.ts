import { FACTORY_HEX_ID } from "#engine/data/board.ts";
import {
  OBJECTIVE_CARDS_PART_A,
  getCharacterHexId,
  type ObjectiveCardDef,
} from "#engine/data/objectives-a.ts";
import { OBJECTIVE_CARDS_PART_B } from "#engine/data/objectives-b.ts";
import { legacyObjectives } from "./legacy-objectives.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

export const OBJECTIVE_CARDS: readonly ObjectiveCardDef[] = [
  ...OBJECTIVE_CARDS_PART_A,
  ...OBJECTIVE_CARDS_PART_B,
];

export const OBJECTIVE_CARD_BY_ID: Readonly<Record<number, ObjectiveCardDef>> =
  Object.fromEntries(OBJECTIVE_CARDS.map((card) => [card.id, card]));

export function getObjectiveCard(id: number, printed = true): ObjectiveCardDef {
  const card = OBJECTIVE_CARD_BY_ID[id];
  if (card === undefined) {
    throw new Error(`Unknown objective card id: ${String(id)}`);
  }
  const old = legacyObjectives[id];
  return printed || !old ? card : { ...card, ...old };
}

export function objectiveDescription(
  id: number,
  original: string | undefined,
  printed = true,
): string {
  const old = legacyObjectives[id];
  return !printed && old
    ? old.description
    : (original ?? getObjectiveCard(id).description);
}

export function canClaimObjectiveNow(
  state: CanonicalGameState,
  seatIndex: number,
  objectiveId: number,
): boolean {
  const player = state.players[seatIndex];
  const turn = state.turn;
  if (
    state.phase !== "playing" ||
    (seatIndex !== turn.activeSeat && seatIndex !== turn.overlapPriorSeat) ||
    turn.activeCombat !== null ||
    turn.pendingCombats.length > 0 ||
    turn.pendingEncounter !== null ||
    turn.pendingFactoryClaim
  )
    return false;
  if (player === undefined) return false;
  if (!player.secretObjectiveIds.includes(objectiveId)) return false;
  if (player.faction !== "saxony" && player.stars.includes("objective")) {
    return false;
  }
  const charHex = getCharacterHexId(state, seatIndex);
  return (
    !(charHex === FACTORY_HEX_ID && player.factoryCardId === null) &&
    getObjectiveCard(objectiveId, state.config.printedCardRules).evaluate(
      state,
      seatIndex,
    ).satisfied
  );
}
