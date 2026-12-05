import type { EncounterCardDef } from "#engine/types/effects.ts";

export const ENCOUNTER_CARDS_PART_A: readonly EncounterCardDef[] = [
  {
    id: 1,
    title: "Encounter #1",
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
        label: "Pay 2 Popularity -> Build 1 Structure",
        cost: { kind: "popularity", amount: 2 },
        effect: { kind: "buildStructure", placement: "characterHex" },
      },
    ],
  },
  {
    id: 2,
    title: "Encounter #2",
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
        label: "Pay $2 -> Gain 4 Wood",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "wood",
          amount: 4,
          placement: "characterHex",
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
    id: 3,
    title: "Encounter #3",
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
        label: "Pay 3 Popularity -> Deploy 1 Mech",
        cost: { kind: "popularity", amount: 3 },
        effect: { kind: "deployMech", placement: "characterHex" },
      },
    ],
  },
  {
    id: 4,
    title: "Encounter #4",
    options: [
      {
        optionIndex: 0,
        label: "Gain 1 Food and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 1,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $3 -> Enlist 1 Recruit",
        cost: { kind: "coin", amount: 3 },
        effect: { kind: "enlistRecruit" },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 4 Metal",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "metal",
          amount: 4,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 5,
    title: "Encounter #5",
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
        label: "Pay $4 -> Deploy 1 Mech",
        cost: { kind: "coin", amount: 4 },
        effect: { kind: "deployMech", placement: "characterHex" },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 2 Food and 1 Metal",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "food",
              amount: 2,
              placement: "characterHex",
            },
            {
              kind: "gainResource",
              resourceType: "metal",
              amount: 1,
              placement: "characterHex",
            },
          ],
        },
      },
    ],
  },
  {
    id: 6,
    title: "Encounter #6",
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
        label: "Pay $3 -> Enlist 1 Recruit",
        cost: { kind: "coin", amount: 3 },
        effect: { kind: "enlistRecruit" },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 4 Food",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "food",
          amount: 4,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 7,
    title: "Encounter #7",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Oil and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "oil",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Upgrade 1 Action",
        cost: { kind: "coin", amount: 2 },
        effect: { kind: "upgrade" },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 4 Oil",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "oil",
          amount: 4,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 8,
    title: "Encounter #8",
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
        label: "Pay $2 -> Gain 4 Oil",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "oil",
          amount: 4,
          placement: "characterHex",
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
    id: 9,
    title: "Encounter #9",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Oil and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "oil",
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
        label: "Pay 2 Popularity -> Gain 4 Oil",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "oil",
          amount: 4,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 10,
    title: "Encounter #10",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Oil and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "gainResource",
              resourceType: "oil",
              amount: 2,
              placement: "characterHex",
            },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $4 -> Deploy 1 Mech",
        cost: { kind: "coin", amount: 4 },
        effect: { kind: "deployMech", placement: "characterHex" },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain $2 and 2 Any Resources",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainCoin", amount: 2 },
            {
              kind: "gainResource",
              resourceType: "any",
              amount: 2,
              placement: "characterHex",
            },
          ],
        },
      },
    ],
  },
];
