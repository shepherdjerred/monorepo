import type { EncounterCardDef } from "#engine/types/effects.ts";

export const ENCOUNTER_CARDS_PART_B: readonly EncounterCardDef[] = [
  {
    id: 11,
    title: "Encounter #11",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Food and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 1 Worker and 2 Wood",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainWorker", amount: 1, placement: "characterHex" },
            {
              kind: "gainResource",
              resourceType: "wood",
              amount: 2,
              placement: "characterHex",
            },
          ],
        },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Build 1 Structure",
        cost: { kind: "popularity", amount: 2 },
        effect: { kind: "buildStructure", placement: "characterHex" },
      },
    ],
  },
  {
    id: 12,
    title: "Encounter #12",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Food and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $3 -> Build 1 Structure",
        cost: { kind: "coin", amount: 3 },
        effect: { kind: "buildStructure", placement: "characterHex" },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 1 Worker and 3 Wood",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainWorker", amount: 1, placement: "characterHex" },
            {
              kind: "gainResource",
              resourceType: "wood",
              amount: 3,
              placement: "characterHex",
            },
          ],
        },
      },
    ],
  },
  {
    id: 13,
    title: "Encounter #13",
    options: [
      {
        optionIndex: 0,
        label: "Gain $2 and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainCoin", amount: 2 },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 2 Power and 2 Popularity",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainPower", amount: 2 },
            { kind: "gainPopularity", amount: 2 },
          ],
        },
      },
      {
        optionIndex: 2,
        label: "Pay 3 Popularity -> Gain 5 Any Resources",
        cost: { kind: "popularity", amount: 3 },
        effect: {
          kind: "gainResource",
          resourceType: "any",
          amount: 5,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 14,
    title: "Encounter #14",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Food and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 3 Any Resources",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "any",
          amount: 3,
          placement: "characterHex",
        },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 1 Worker and 3 Metal",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainWorker", amount: 1, placement: "characterHex" },
            {
              kind: "gainResource",
              resourceType: "metal",
              amount: 3,
              placement: "characterHex",
            },
          ],
        },
      },
    ],
  },
  {
    id: 15,
    title: "Encounter #15",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Popularity",
        cost: { kind: "free" },
        effect: { kind: "gainPopularity", amount: 2 },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 3 Any Resources",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "any",
          amount: 3,
          placement: "characterHex",
        },
      },
      {
        optionIndex: 2,
        label: "Pay 3 Popularity -> Gain 5 Any Resources",
        cost: { kind: "popularity", amount: 3 },
        effect: {
          kind: "gainResource",
          resourceType: "any",
          amount: 5,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 16,
    title: "Encounter #16",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Food and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 1 Worker and 2 Any Resources",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainWorker", amount: 1, placement: "characterHex" },
            {
              kind: "gainResource",
              resourceType: "any",
              amount: 2,
              placement: "characterHex",
            },
          ],
        },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Enlist 1 Recruit",
        cost: { kind: "popularity", amount: 2 },
        effect: { kind: "enlistRecruit" },
      },
    ],
  },
  {
    id: 17,
    title: "Encounter #17",
    options: [
      {
        optionIndex: 0,
        label: "Gain 1 Combat Card and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "drawCombatCard", amount: 1 },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 2 Power and 2 Combat Cards",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainPower", amount: 2 },
            { kind: "drawCombatCard", amount: 2 },
          ],
        },
      },
      {
        optionIndex: 2,
        label: "Pay 3 Popularity -> Deploy 1 Mech",
        cost: { kind: "popularity", amount: 3 },
        effect: { kind: "deployMech", placement: "characterHex" },
      },
    ],
  },
  {
    id: 18,
    title: "Encounter #18",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Food and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 3 Any Resources",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "any",
          amount: 3,
          placement: "characterHex",
        },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 1 Worker and 3 Wood",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainWorker", amount: 1, placement: "characterHex" },
            {
              kind: "gainResource",
              resourceType: "wood",
              amount: 3,
              placement: "characterHex",
            },
          ],
        },
      },
    ],
  },
  {
    id: 19,
    title: "Encounter #19",
    options: [
      {
        optionIndex: 0,
        label: "Gain $2 and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainCoin", amount: 2 },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 4 Food",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "food",
          amount: 4,
          placement: "characterHex",
        },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 2 Combat Cards and 3 Power",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "drawCombatCard", amount: 2 },
            { kind: "gainPower", amount: 3 },
          ],
        },
      },
    ],
  },
];
