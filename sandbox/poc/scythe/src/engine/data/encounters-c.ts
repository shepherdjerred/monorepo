import type { EncounterCardDef } from "#engine/types/effects.ts";

export const ENCOUNTER_CARDS_PART_C: readonly EncounterCardDef[] = [
  {
    id: 20,
    title: "Encounter #20",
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
        label: "Pay $2 -> Gain 3 Popularity",
        cost: { kind: "coin", amount: 2 },
        effect: { kind: "gainPopularity", amount: 3 },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Gain 4 Wood",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "wood",
          amount: 4,
          placement: "characterHex",
        },
      },
    ],
  },
  {
    id: 21,
    title: "Encounter #21",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Popularity",
        cost: { kind: "free" },
        effect: { kind: "gainPopularity", amount: 2 },
      },
      {
        optionIndex: 1,
        label: "Pay $4 -> Deploy 1 Mech",
        cost: { kind: "coin", amount: 4 },
        effect: { kind: "deployMech", placement: "characterHex" },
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
  {
    id: 22,
    title: "Encounter #22",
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
        label: "Pay $2 -> Gain 4 Metal",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "metal",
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
    id: 23,
    title: "Encounter #23",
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
    id: 24,
    title: "Encounter #24",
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
        label: "Pay 3 Popularity -> Deploy 1 Mech",
        cost: { kind: "popularity", amount: 3 },
        effect: { kind: "deployMech", placement: "characterHex" },
      },
    ],
  },
  {
    id: 25,
    title: "Encounter #25",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Power and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainPower", amount: 2 },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 4 Power",
        cost: { kind: "coin", amount: 2 },
        effect: { kind: "gainPower", amount: 4 },
      },
      {
        optionIndex: 2,
        label: "Pay 2 Popularity -> Upgrade and Gain 2 Any Resources",
        cost: { kind: "popularity", amount: 2 },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "upgrade" },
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
  {
    id: 26,
    title: "Encounter #26",
    options: [
      {
        optionIndex: 0,
        label: "Gain 2 Power and 1 Popularity",
        cost: { kind: "free" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "gainPower", amount: 2 },
            { kind: "gainPopularity", amount: 1 },
          ],
        },
      },
      {
        optionIndex: 1,
        label: "Pay $2 -> Gain 3 Popularity",
        cost: { kind: "coin", amount: 2 },
        effect: { kind: "gainPopularity", amount: 3 },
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
    id: 27,
    title: "Encounter #27",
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
        label: "Pay $2 -> Gain 4 Metal",
        cost: { kind: "coin", amount: 2 },
        effect: {
          kind: "gainResource",
          resourceType: "metal",
          amount: 4,
          placement: "characterHex",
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
    id: 28,
    title: "Encounter #28",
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
        label: "Pay 2 Popularity -> Build 1 Structure",
        cost: { kind: "popularity", amount: 2 },
        effect: { kind: "buildStructure", placement: "characterHex" },
      },
    ],
  },
];
