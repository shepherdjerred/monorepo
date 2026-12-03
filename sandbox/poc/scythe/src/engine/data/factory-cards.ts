import type { FactoryCardDef } from "#engine/types/effects.ts";

// Verified directly against Scythe Digital Edition FactoryCard.SetActions (#1..#18).
export const FACTORY_CARDS: readonly FactoryCardDef[] = [
  {
    id: 1,
    label: "Pay $1 + 1 Combat Card -> Produce on 2 territories",
    cost: {
      kind: "all",
      costs: [
        { kind: "coin", amount: 1 },
        { kind: "combatCard", amount: 1 },
      ],
    },
    effect: { kind: "produceHexes", maxHexes: 2 },
  },
  {
    id: 2,
    label: "Pay 1 Popularity -> Enlist + Upgrade",
    cost: { kind: "popularity", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [{ kind: "enlistRecruit" }, { kind: "upgrade" }],
    },
  },
  {
    id: 3,
    label: "Pay 1 Combat Card -> Gain 2 Popularity",
    cost: { kind: "combatCard", amount: 1 },
    effect: { kind: "gainPopularity", amount: 2 },
  },
  {
    id: 4,
    label: "Pay 1 Combat Card -> Gain $3",
    cost: { kind: "combatCard", amount: 1 },
    effect: { kind: "gainCoin", amount: 3 },
  },
  {
    id: 5,
    label: "Pay 1 Power -> Gain 2 Popularity",
    cost: { kind: "power", amount: 1 },
    effect: { kind: "gainPopularity", amount: 2 },
  },
  {
    id: 6,
    label: "Pay 1 Power -> Gain $3",
    cost: { kind: "power", amount: 1 },
    effect: { kind: "gainCoin", amount: 3 },
  },
  {
    id: 7,
    label: "Pay 1 Popularity -> Deploy Mech + Build Structure",
    cost: { kind: "popularity", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "deployMech", placement: "anyWorkerHex" },
        { kind: "buildStructure", placement: "anyWorkerHex" },
      ],
    },
  },
  {
    id: 8,
    label: "Pay 1 Combat Card -> Gain 3 Any Resources",
    cost: { kind: "combatCard", amount: 1 },
    effect: {
      kind: "gainResource",
      resourceType: "any",
      amount: 3,
      placement: "anyWorkerHex",
    },
  },
  {
    id: 9,
    label: "Pay $2 -> Upgrade + Gain 1 Popularity",
    cost: { kind: "coin", amount: 2 },
    effect: {
      kind: "sequence",
      effects: [{ kind: "upgrade" }, { kind: "gainPopularity", amount: 1 }],
    },
  },
  {
    id: 10,
    label: "Pay $2 -> Deploy Mech + Gain 1 Power",
    cost: { kind: "coin", amount: 2 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "deployMech", placement: "anyWorkerHex" },
        { kind: "gainPower", amount: 1 },
      ],
    },
  },
  {
    id: 11,
    label: "Pay $2 -> Build Structure + Gain 1 Popularity",
    cost: { kind: "coin", amount: 2 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "buildStructure", placement: "anyWorkerHex" },
        { kind: "gainPopularity", amount: 1 },
      ],
    },
  },
  {
    id: 12,
    label: "Pay $2 -> Enlist + Gain 1 Power",
    cost: { kind: "coin", amount: 2 },
    effect: {
      kind: "sequence",
      effects: [{ kind: "enlistRecruit" }, { kind: "gainPower", amount: 1 }],
    },
  },
  {
    id: 13,
    label: "Pay 1 Food -> Deploy Mech + Build Structure",
    cost: { kind: "resource", resourceType: "food", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "deployMech", placement: "anyWorkerHex" },
        { kind: "buildStructure", placement: "anyWorkerHex" },
      ],
    },
  },
  {
    id: 14,
    label: "Pay 1 Combat Card -> Gain 1 Worker + $2",
    cost: { kind: "combatCard", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "gainWorker", amount: 1, placement: "anyWorkerHex" },
        { kind: "gainCoin", amount: 2 },
      ],
    },
  },
  {
    id: 15,
    label: "Pay 1 Metal -> Gain 1 Combat Card + 2 Power",
    cost: { kind: "resource", resourceType: "metal", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "drawCombatCard", amount: 1 },
        { kind: "gainPower", amount: 2 },
      ],
    },
  },
  {
    id: 16,
    label: "Pay 1 Metal -> Gain 1 Power + 1 Popularity + $2",
    cost: { kind: "resource", resourceType: "metal", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [
        { kind: "gainPower", amount: 1 },
        { kind: "gainPopularity", amount: 1 },
        { kind: "gainCoin", amount: 2 },
      ],
    },
  },
  {
    id: 17,
    label: "Pay 1 Combat Card -> Upgrade + Gain 1 Power",
    cost: { kind: "combatCard", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [{ kind: "upgrade" }, { kind: "gainPower", amount: 1 }],
    },
  },
  {
    id: 18,
    label: "Pay 1 Food -> Enlist + Upgrade",
    cost: { kind: "resource", resourceType: "food", amount: 1 },
    effect: {
      kind: "sequence",
      effects: [{ kind: "enlistRecruit" }, { kind: "upgrade" }],
    },
  },
];

export const FACTORY_CARD_BY_ID: Readonly<Record<number, FactoryCardDef>> =
  Object.fromEntries(FACTORY_CARDS.map((card) => [card.id, card]));

export function getFactoryCard(id: number): FactoryCardDef {
  const card = FACTORY_CARD_BY_ID[id];
  if (card === undefined) {
    throw new Error(`Unknown factory card id: ${String(id)}`);
  }
  return card;
}
