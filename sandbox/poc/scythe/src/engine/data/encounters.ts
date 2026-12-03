import { ENCOUNTER_CARDS_PART_A } from "#engine/data/encounters-a.ts";
import { ENCOUNTER_CARDS_PART_B } from "#engine/data/encounters-b.ts";
import { ENCOUNTER_CARDS_PART_C } from "#engine/data/encounters-c.ts";
import type { EncounterCardDef } from "#engine/types/effects.ts";

// Verified 1:1 against Scythe Digital Edition EncounterCard.SetSections (#1..#28).
// Promo encounters #29-#36 are excluded for base-game fidelity.
export const ENCOUNTER_CARDS: readonly EncounterCardDef[] = [
  ...ENCOUNTER_CARDS_PART_A,
  ...ENCOUNTER_CARDS_PART_B,
  ...ENCOUNTER_CARDS_PART_C,
];

export const ENCOUNTER_CARD_BY_ID: Readonly<Record<number, EncounterCardDef>> =
  Object.fromEntries(ENCOUNTER_CARDS.map((card) => [card.id, card]));

export function getEncounterCard(id: number): EncounterCardDef {
  const card = ENCOUNTER_CARD_BY_ID[id];
  if (card === undefined) {
    throw new Error(`Unknown encounter card id: ${String(id)}`);
  }
  return card;
}
