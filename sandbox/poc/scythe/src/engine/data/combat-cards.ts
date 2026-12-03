import type { CombatCardInstance } from "#engine/types/state.ts";

function buildCombatCards(): readonly CombatCardInstance[] {
  const cards: CombatCardInstance[] = [];
  let id = 1;
  const counts: readonly (readonly [2 | 3 | 4 | 5, number])[] = [
    [2, 16],
    [3, 12],
    [4, 8],
    [5, 6],
  ];
  for (const [power, count] of counts) {
    for (let i = 0; i < count; i++) {
      cards.push({ id, power });
      id++;
    }
  }
  return cards;
}

export const COMBAT_CARDS: readonly CombatCardInstance[] = buildCombatCards();

export const COMBAT_CARD_BY_ID: Readonly<Record<number, CombatCardInstance>> =
  Object.fromEntries(COMBAT_CARDS.map((card) => [card.id, card]));

export function getCombatCardPower(cardId: number): 2 | 3 | 4 | 5 {
  const card = COMBAT_CARD_BY_ID[cardId];
  if (card === undefined) {
    throw new Error(`Unknown combat card id: ${String(cardId)}`);
  }
  return card.power;
}
