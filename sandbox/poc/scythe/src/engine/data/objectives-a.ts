import { FACTORY_HEX_ID, getHexDef } from "#engine/data/board.ts";
import {
  getControlledHexIds,
  getPlayerDeployedUnits,
  getResourcesOnHex,
} from "#engine/rules/control.ts";
import type { ObjectiveEvaluation } from "#engine/types/effects.ts";
import type {
  CanonicalGameState,
  HexId,
  PlayerState,
  TerrainId,
} from "#engine/types/state.ts";

export type ObjectiveCardDef = {
  readonly id: number;
  readonly name: string;
  readonly description: string;
  readonly evaluate: (
    state: CanonicalGameState,
    seatIndex: number,
  ) => ObjectiveEvaluation;
};

export function getCharacterHexId(
  state: CanonicalGameState,
  seatIndex: number,
): HexId | null {
  const charUnit = getPlayerDeployedUnits(state, seatIndex, "character")[0];
  return charUnit === undefined ? null : charUnit.location;
}

export function getPlayerOrFail(
  state: CanonicalGameState,
  seatIndex: number,
): PlayerState {
  const player = state.players[seatIndex];
  if (player === undefined) {
    throw new Error(`Invalid seatIndex: ${String(seatIndex)}`);
  }
  return player;
}

export function countSurroundingControlled(
  state: CanonicalGameState,
  seatIndex: number,
  centerHexId: HexId,
): number {
  const controlled = new Set(getControlledHexIds(state, seatIndex));
  const center = getHexDef(centerHexId);
  let count = 0;
  for (const nbId of Object.values(center.neighbors)) {
    if (controlled.has(nbId)) {
      count++;
    }
  }
  return count;
}

function countControlledTerrain(
  state: CanonicalGameState,
  seatIndex: number,
  terrain: TerrainId,
): number {
  return getControlledHexIds(state, seatIndex).filter(
    (hexId) => getHexDef(hexId).terrain === terrain,
  ).length;
}

export const OBJECTIVE_CARDS_PART_A: readonly ObjectiveCardDef[] = [
  {
    id: 1,
    name: "Higher Ground",
    description: "Control at least 3 Mountain territories.",
    evaluate: (state, seat) => {
      const current = countControlledTerrain(state, seat, "mountain");
      return {
        satisfied: current >= 3,
        current,
        target: 3,
        summary: `${String(current)}/3 Mountains`,
      };
    },
  },
  {
    id: 2,
    name: "Underworld",
    description: "Control at least 3 Tunnel territories.",
    evaluate: (state, seat) => {
      const current = getControlledHexIds(state, seat).filter(
        (id) => getHexDef(id).isTunnel,
      ).length;
      return {
        satisfied: current >= 3,
        current,
        target: 3,
        summary: `${String(current)}/3 Tunnels`,
      };
    },
  },
  {
    id: 3,
    name: "Harvest",
    description: "Control at least 3 Farm territories.",
    evaluate: (state, seat) => {
      const current = countControlledTerrain(state, seat, "farm");
      return {
        satisfied: current >= 3,
        current,
        target: 3,
        summary: `${String(current)}/3 Farms`,
      };
    },
  },
  {
    id: 4,
    name: "Polar Expedition",
    description: "Control at least 3 Tundra territories.",
    evaluate: (state, seat) => {
      const current = countControlledTerrain(state, seat, "tundra");
      return {
        satisfied: current >= 3,
        current,
        target: 3,
        summary: `${String(current)}/3 Tundras`,
      };
    },
  },
  {
    id: 5,
    name: "King of the Hill",
    description: "Control the Factory and have the most Power (no ties).",
    evaluate: (state, seat) => {
      const controlsFactory = getControlledHexIds(state, seat).includes(
        FACTORY_HEX_ID,
      );
      const myPower = getPlayerOrFail(state, seat).power;
      const strictlyStrongest = state.players.every(
        (p) => p.seatIndex === seat || myPower > p.power,
      );
      const satisfied = controlsFactory && strictlyStrongest;
      return {
        satisfied,
        current: satisfied ? 1 : 0,
        target: 1,
        summary: controlsFactory
          ? strictlyStrongest
            ? "Factory + strongest"
            : "Need strictly highest Power"
          : "Need Factory control",
      };
    },
  },
  {
    id: 6,
    name: "Send One Back as a Warning",
    description: "Have won at least 1 combat and have at least 7 Power.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const wonCombat = p.stars.includes("combat");
      const satisfied = wonCombat && p.power >= 7;
      return {
        satisfied,
        current: p.power,
        target: 7,
        summary: `${wonCombat ? "Combat won" : "Need combat win"}, ${String(p.power)}/7 Power`,
      };
    },
  },
  {
    id: 7,
    name: "Machine over Man",
    description:
      "Have a Factory card, at least 1 Mech, and no more than 3 Workers.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const hasFactory = p.factoryCardId !== null;
      const mechs = getPlayerDeployedUnits(state, seat, "mech").length;
      const workers = getPlayerDeployedUnits(state, seat, "worker").length;
      const satisfied = hasFactory && mechs >= 1 && workers <= 3;
      return {
        satisfied,
        current: satisfied ? 1 : 0,
        target: 1,
        summary: `Factory:${hasFactory ? "yes" : "no"} Mechs:${String(mechs)} Workers:${String(workers)}<=3`,
      };
    },
  },
  {
    id: 8,
    name: "A Wolf Among the Sheep",
    description:
      "Have at most $2, at least 4 Workers, and at least 7 Popularity.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const workers = getPlayerDeployedUnits(state, seat, "worker").length;
      const satisfied = p.coins <= 2 && workers >= 4 && p.popularity >= 7;
      return {
        satisfied,
        current: satisfied ? 1 : 0,
        target: 1,
        summary: `$${String(p.coins)}<=2 Workers:${String(workers)}/4 Pop:${String(p.popularity)}/7`,
      };
    },
  },
  {
    id: 9,
    name: "Divide and Conquer",
    description:
      "Control at least 9 territories that each contain at least 1 Resource.",
    evaluate: (state, seat) => {
      const current = getControlledHexIds(state, seat).filter((hexId) => {
        const hex = getHexDef(hexId);
        return (
          hex.terrain !== "lake" &&
          hex.terrain !== "home" &&
          getResourcesOnHex(state, hexId).length > 0
        );
      }).length;
      return {
        satisfied: current >= 9,
        current,
        target: 9,
        summary: `${String(current)}/9 resource territories`,
      };
    },
  },
  {
    id: 10,
    name: "Woodland",
    description: "Control at least 3 Forest territories.",
    evaluate: (state, seat) => {
      const current = countControlledTerrain(state, seat, "forest");
      return {
        satisfied: current >= 3,
        current,
        target: 3,
        summary: `${String(current)}/3 Forests`,
      };
    },
  },
  {
    id: 11,
    name: "Mayor",
    description: "Control at least 3 Village territories.",
    evaluate: (state, seat) => {
      const current = countControlledTerrain(state, seat, "village");
      return {
        satisfied: current >= 3,
        current,
        target: 3,
        summary: `${String(current)}/3 Villages`,
      };
    },
  },
  {
    id: 12,
    name: "Wealthy",
    description: "Have at least $20.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      return {
        satisfied: p.coins >= 20,
        current: p.coins,
        target: 20,
        summary: `$${String(p.coins)}/$20`,
      };
    },
  },
];
