import { ENCOUNTER_CARDS_PART_A } from "#engine/data/encounters-a.ts";
import { ENCOUNTER_CARDS_PART_B } from "#engine/data/encounters-b.ts";
import { ENCOUNTER_CARDS_PART_C } from "#engine/data/encounters-c.ts";
import type {
  EncounterCardDef,
  EncounterOptionDef,
  ResourceType,
} from "#engine/types/effects.ts";

// Verified 1:1 against Scythe Digital Edition EncounterCard.SetSections (#1..#28).
// Promo encounters #29-#36 are excluded for base-game fidelity.
export const ENCOUNTER_CARDS: readonly EncounterCardDef[] = [
  ...ENCOUNTER_CARDS_PART_A,
  ...ENCOUNTER_CARDS_PART_B,
  ...ENCOUNTER_CARDS_PART_C,
];

export const ENCOUNTER_CARD_BY_ID: Readonly<Record<number, EncounterCardDef>> =
  Object.fromEntries(ENCOUNTER_CARDS.map((card) => [card.id, card]));

// Persisted command ledgers must replay the original goods, even if later spent.
const previousRewards: Readonly<
  Record<
    number,
    {
      option: number;
      material: ResourceType;
      count: number;
      label: string;
    }
  >
> = {
  3: {
    option: 1,
    material: "wood",
    count: 2,
    label: "Pay $2 for 1 worker and 2 wood",
  },
  4: {
    option: 0,
    material: "food",
    count: 1,
    label: "Gain 1 food and 1 popularity",
  },
  5: {
    option: 2,
    material: "metal",
    count: 1,
    label: "Pay 2 popularity for 2 food and 1 metal",
  },
  11: {
    option: 1,
    material: "wood",
    count: 2,
    label: "Pay $2 for 1 worker and 2 wood",
  },
  23: {
    option: 2,
    material: "wood",
    count: 3,
    label: "Pay 2 popularity for 1 worker and 3 wood",
  },
};
export function encounterEffectText(
  id: number,
  choice: EncounterOptionDef,
  original: string | undefined,
  printed = true,
): string {
  return !printed && previousRewards[id]?.option === choice.optionIndex
    ? choice.label
    : (original ?? choice.label);
}
export function getEncounterCard(id: number, printed = true): EncounterCardDef {
  const card = ENCOUNTER_CARD_BY_ID[id];
  if (card === undefined) {
    throw new Error(`Unknown encounter card id: ${String(id)}`);
  }
  const old = previousRewards[id];
  if (printed || !old) return card;
  const options: [EncounterOptionDef, EncounterOptionDef, EncounterOptionDef] =
    [...card.options];
  const option = options[old.option];
  if (option?.effect.kind !== "sequence")
    throw new Error("Expected historical encounter sequence");
  const effects = [...option.effect.effects];
  const resourceIndex = effects.findLastIndex(
    (effect) => effect.kind === "gainResource",
  );
  effects[resourceIndex] = {
    kind: "gainResource",
    resourceType: old.material,
    amount: old.count,
    placement: "characterHex",
  };
  options[old.option] = {
    ...option,
    label: old.label,
    effect: { kind: "sequence", effects },
  };
  return { ...card, options };
}
