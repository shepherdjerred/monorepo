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
    if (
      controlled.has(nbId) &&
      (state.config.printedCardRules === false ||
        getHexDef(nbId).terrain !== "home")
    ) {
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

function stockpileProgress(pile: { count: number; types: number }) {
  return Math.min(9, pile.count) + pile.types;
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
    description:
      "Control the Factory with power at least as high as every rival.",
    evaluate: (state, seat) => {
      const controlsFactory = getControlledHexIds(state, seat).includes(
        FACTORY_HEX_ID,
      );
      const myPower = getPlayerOrFail(state, seat).power;
      const highestPower = Math.max(...state.players.map((p) => p.power));
      const satisfied = controlsFactory && myPower === highestPower;
      return {
        satisfied,
        current: satisfied ? 1 : 0,
        target: 1,
        summary: `${controlsFactory ? "Factory controlled" : "Factory needed"} · Power ${String(myPower)} of ${String(highestPower)}`,
      };
    },
  },
  {
    id: 6,
    name: "Send One Back as a Warning",
    description:
      "Make an enemy worker retreat on your turn and retain at least 7 power.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const retreat =
        (state.turn.activeSeat === seat &&
          state.turn.forcedWorkerRetreat === true) ||
        (state.turn.overlapPriorSeat === seat &&
          state.turn.overlapPriorForcedWorkerRetreat === true);
      const satisfied = retreat && p.power >= 7;
      return {
        satisfied,
        current: p.power,
        target: 7,
        summary: `${retreat ? "Enemy worker retreated" : "Enemy worker retreat needed this turn"} · Power ${String(p.power)} of 7`,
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
        summary: `${hasFactory ? "Factory card held" : "Factory card needed"} · Mechs ${String(mechs)} of 1 · Workers ${String(workers)} (maximum 3)`,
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
        summary: `$${String(p.coins)} (maximum $2) · Workers ${String(workers)} of 4 · Popularity ${String(p.popularity)} of 7`,
      };
    },
  },
  {
    id: 9,
    name: "Winter Stockpile",
    description:
      "Gather at least 9 resource tokens on one territory you control, including all 4 resource types.",
    evaluate: (state, seat) => {
      const piles = getControlledHexIds(state, seat)
        .filter((id) => getHexDef(id).terrain !== "home")
        .map((id) => {
          const tokens = getResourcesOnHex(state, id);
          return {
            count: tokens.length,
            types: new Set(tokens.map((r) => r.type)).size,
          };
        });
      // Show a single real territory, favoring the pile closest to both requirements.
      const best = piles.reduce(
        (a, b) => (stockpileProgress(b) > stockpileProgress(a) ? b : a),
        {
          count: 0,
          types: 0,
        },
      );
      return {
        satisfied: best.count >= 9 && best.types === 4,
        current: best.count,
        target: 9,
        summary: `Best territory: ${String(best.count)} of 9 resource tokens · ${String(best.types)} of 4 types`,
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
