import type {
  BottomActionId,
  PlayerMatId,
  TopActionId,
} from "#engine/types/state.ts";

export type TopSectionSpec = {
  readonly action: TopActionId;
  readonly baseMoveUnits?: number;
  readonly upgradedMoveUnits?: number;
  readonly baseGainCoin?: number;
  readonly upgradedGainCoin?: number;
  readonly baseBolsterPower?: number;
  readonly upgradedBolsterPower?: number;
  readonly baseBolsterCards?: number;
  readonly upgradedBolsterCards?: number;
  readonly baseTradeResources?: number;
  readonly baseTradePopularity?: number;
  readonly upgradedTradePopularity?: number;
  readonly baseProduceHexes?: number;
  readonly upgradedProduceHexes?: number;
};

export type BottomSectionSpec = {
  readonly action: BottomActionId;
  readonly baseCost: number;
  readonly minCost: number;
  readonly maxUpgrades: number;
  readonly coinReward: number;
};

export type PlayerMatSectionDef = {
  readonly sectionIndex: 0 | 1 | 2 | 3;
  readonly top: TopSectionSpec;
  readonly bottom: BottomSectionSpec;
};

export type PlayerMatDef = {
  readonly id: PlayerMatId;
  readonly name: string;
  readonly turnOrderPriority: 1 | 2 | 4 | 6 | 7;
  readonly startingPopularity: number;
  readonly startingCoins: number;
  readonly startingObjectives: 2;
  readonly sections: readonly [
    PlayerMatSectionDef,
    PlayerMatSectionDef,
    PlayerMatSectionDef,
    PlayerMatSectionDef,
  ];
};

function makeTop(action: TopActionId): TopSectionSpec {
  switch (action) {
    case "move_gain":
      return {
        action,
        baseMoveUnits: 2,
        upgradedMoveUnits: 3,
        baseGainCoin: 1,
        upgradedGainCoin: 2,
      };
    case "bolster":
      return {
        action,
        baseBolsterPower: 2,
        upgradedBolsterPower: 3,
        baseBolsterCards: 1,
        upgradedBolsterCards: 2,
      };
    case "trade":
      return {
        action,
        baseTradeResources: 2,
        baseTradePopularity: 1,
        upgradedTradePopularity: 2,
      };
    case "produce":
      return {
        action,
        baseProduceHexes: 2,
        upgradedProduceHexes: 3,
      };
  }
}

export const PLAYER_MATS: Readonly<Record<PlayerMatId, PlayerMatDef>> = {
  industrial: {
    id: "industrial",
    name: "Industrial",
    turnOrderPriority: 1,
    startingPopularity: 2,
    startingCoins: 4,
    startingObjectives: 2,
    sections: [
      {
        sectionIndex: 0,
        top: makeTop("bolster"),
        bottom: {
          action: "upgrade",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 3,
        },
      },
      {
        sectionIndex: 1,
        top: makeTop("produce"),
        bottom: {
          action: "deploy",
          baseCost: 3,
          minCost: 1,
          maxUpgrades: 2,
          coinReward: 2,
        },
      },
      {
        sectionIndex: 2,
        top: makeTop("move_gain"),
        bottom: {
          action: "build",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 1,
        },
      },
      {
        sectionIndex: 3,
        top: makeTop("trade"),
        bottom: {
          action: "enlist",
          baseCost: 4,
          minCost: 2,
          maxUpgrades: 2,
          coinReward: 0,
        },
      },
    ],
  },
  engineering: {
    id: "engineering",
    name: "Engineering",
    turnOrderPriority: 2,
    startingPopularity: 2,
    startingCoins: 5,
    startingObjectives: 2,
    sections: [
      {
        sectionIndex: 0,
        top: makeTop("produce"),
        bottom: {
          action: "upgrade",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 2,
        },
      },
      {
        sectionIndex: 1,
        top: makeTop("trade"),
        bottom: {
          action: "deploy",
          baseCost: 4,
          minCost: 2,
          maxUpgrades: 2,
          coinReward: 0,
        },
      },
      {
        sectionIndex: 2,
        top: makeTop("bolster"),
        bottom: {
          action: "build",
          baseCost: 3,
          minCost: 1,
          maxUpgrades: 2,
          coinReward: 3,
        },
      },
      {
        sectionIndex: 3,
        top: makeTop("move_gain"),
        bottom: {
          action: "enlist",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 1,
        },
      },
    ],
  },
  patriotic: {
    id: "patriotic",
    name: "Patriotic",
    turnOrderPriority: 4,
    startingPopularity: 2,
    startingCoins: 6,
    startingObjectives: 2,
    sections: [
      {
        sectionIndex: 0,
        top: makeTop("move_gain"),
        bottom: {
          action: "upgrade",
          baseCost: 2,
          minCost: 2,
          maxUpgrades: 0,
          coinReward: 1,
        },
      },
      {
        sectionIndex: 1,
        top: makeTop("bolster"),
        bottom: {
          action: "deploy",
          baseCost: 4,
          minCost: 1,
          maxUpgrades: 3,
          coinReward: 3,
        },
      },
      {
        sectionIndex: 2,
        top: makeTop("trade"),
        bottom: {
          action: "build",
          baseCost: 4,
          minCost: 2,
          maxUpgrades: 2,
          coinReward: 0,
        },
      },
      {
        sectionIndex: 3,
        top: makeTop("produce"),
        bottom: {
          action: "enlist",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 2,
        },
      },
    ],
  },
  mechanical: {
    id: "mechanical",
    name: "Mechanical",
    turnOrderPriority: 6,
    startingPopularity: 3,
    startingCoins: 6,
    startingObjectives: 2,
    sections: [
      {
        sectionIndex: 0,
        top: makeTop("trade"),
        bottom: {
          action: "upgrade",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 0,
        },
      },
      {
        sectionIndex: 1,
        top: makeTop("bolster"),
        bottom: {
          action: "deploy",
          baseCost: 3,
          minCost: 1,
          maxUpgrades: 2,
          coinReward: 2,
        },
      },
      {
        sectionIndex: 2,
        top: makeTop("move_gain"),
        bottom: {
          action: "build",
          baseCost: 3,
          minCost: 2,
          maxUpgrades: 1,
          coinReward: 2,
        },
      },
      {
        sectionIndex: 3,
        top: makeTop("produce"),
        bottom: {
          action: "enlist",
          baseCost: 4,
          minCost: 2,
          maxUpgrades: 2,
          coinReward: 2,
        },
      },
    ],
  },
  agricultural: {
    id: "agricultural",
    name: "Agricultural",
    turnOrderPriority: 7,
    startingPopularity: 4,
    startingCoins: 7,
    startingObjectives: 2,
    sections: [
      {
        sectionIndex: 0,
        top: makeTop("move_gain"),
        bottom: {
          action: "upgrade",
          baseCost: 2,
          minCost: 2,
          maxUpgrades: 0,
          coinReward: 1,
        },
      },
      {
        sectionIndex: 1,
        top: makeTop("trade"),
        bottom: {
          action: "deploy",
          baseCost: 4,
          minCost: 2,
          maxUpgrades: 2,
          coinReward: 0,
        },
      },
      {
        sectionIndex: 2,
        top: makeTop("produce"),
        bottom: {
          action: "build",
          baseCost: 4,
          minCost: 2,
          maxUpgrades: 2,
          coinReward: 3,
        },
      },
      {
        sectionIndex: 3,
        top: makeTop("bolster"),
        bottom: {
          action: "enlist",
          baseCost: 3,
          minCost: 1,
          maxUpgrades: 2,
          coinReward: 2,
        },
      },
    ],
  },
};

export const BASE_PLAYER_MAT_IDS: readonly PlayerMatId[] = [
  "industrial",
  "engineering",
  "patriotic",
  "mechanical",
  "agricultural",
];

export const BOTTOM_RESOURCE_COST_TYPE: Readonly<
  Record<BottomActionId, "oil" | "metal" | "wood" | "food">
> = {
  upgrade: "oil",
  deploy: "metal",
  build: "wood",
  enlist: "food",
};
