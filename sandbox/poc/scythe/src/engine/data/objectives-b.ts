import { BOARD_HEXES, FACTORY_HEX_ID } from "#engine/data/board.ts";
import {
  countSurroundingControlled,
  getCharacterHexId,
  getPlayerOrFail,
  type ObjectiveCardDef,
} from "#engine/data/objectives-a.ts";
import {
  getControlledHexIds,
  getControlledResources,
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
  getResourcesOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";

export const OBJECTIVE_CARDS_PART_B: readonly ObjectiveCardDef[] = [
  {
    id: 13,
    name: "Foundations of the Empire",
    description: "Control at least 6 territories containing Encounter tokens.",
    evaluate: (state, seat) => {
      const tokenSet = new Set(state.encounterTokens);
      const current = getControlledHexIds(state, seat).filter((hexId) =>
        tokenSet.has(hexId),
      ).length;
      return {
        satisfied: current >= 6,
        current,
        target: 6,
        summary: `${String(current)}/6 encounter territories`,
      };
    },
  },
  {
    id: 14,
    name: "Balanced",
    description:
      "Have at least 1 of each Resource, 1 Mech, 1 Structure, 1 Recruit, and 1 Upgrade.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const res = getControlledResources(state, seat);
      const hasAllRes =
        res.some((r) => r.type === "food") &&
        res.some((r) => r.type === "wood") &&
        res.some((r) => r.type === "metal") &&
        res.some((r) => r.type === "oil");
      const hasMech = getPlayerDeployedUnits(state, seat, "mech").length > 0;
      const hasStruct = getPlayerBuiltStructures(state, seat).length > 0;
      const hasRecruit = p.enlistedBonuses.length > 0;
      const hasUpgrade = p.upgradesDone.length > 0;
      const count =
        (hasAllRes ? 1 : 0) +
        (hasMech ? 1 : 0) +
        (hasStruct ? 1 : 0) +
        (hasRecruit ? 1 : 0) +
        (hasUpgrade ? 1 : 0);
      return {
        satisfied: count === 5,
        current: count,
        target: 5,
        summary: `${String(count)}/5 pillars`,
      };
    },
  },
  {
    id: 15,
    name: "A Few Good Men",
    description:
      "Have the exact same number of enlisted Recruits as deployed Workers.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const recruits = p.enlistedBonuses.length;
      const workers = getPlayerDeployedUnits(state, seat, "worker").length;
      return {
        satisfied: recruits === workers,
        current: recruits,
        target: workers,
        summary: `Recruits ${String(recruits)} == Workers ${String(workers)}`,
      };
    },
  },
  {
    id: 16,
    name: "Stockpile",
    description:
      "Control a territory with your Character, exactly 1 Mech, exactly 1 Worker, and at least 5 Resources.",
    evaluate: (state, seat) => {
      const charHex = getCharacterHexId(state, seat);
      if (charHex === null) {
        return {
          satisfied: false,
          current: 0,
          target: 5,
          summary: "No character",
        };
      }
      const units = getUnitsOnHex(state, charHex).filter(
        (u) => u.ownerSeat === seat,
      );
      const mechs = units.filter((u) => u.kind === "mech").length;
      const workers = units.filter((u) => u.kind === "worker").length;
      const resources = getResourcesOnHex(state, charHex).length;
      return {
        satisfied: mechs === 1 && workers === 1 && resources >= 5,
        current: resources,
        target: 5,
        summary: `M:${String(mechs)}/1 W:${String(workers)}/1 Res:${String(resources)}/5`,
      };
    },
  },
  {
    id: 17,
    name: "Hegemony",
    description:
      "Have no Factory card and control at least 2 territories surrounding the Factory.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const surrounding = countSurroundingControlled(
        state,
        seat,
        FACTORY_HEX_ID,
      );
      return {
        satisfied: p.factoryCardId === null && surrounding >= 2,
        current: surrounding,
        target: 2,
        summary:
          p.factoryCardId === null
            ? `${String(surrounding)}/2 around Factory`
            : "Already has Factory card",
      };
    },
  },
  {
    id: 18,
    name: "A Peaceful Land",
    description:
      "Have 0 Power, at least 13 Popularity, and at least 5 Workers.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const workers = getPlayerDeployedUnits(state, seat, "worker").length;
      return {
        satisfied: p.power === 0 && p.popularity >= 13 && workers >= 5,
        current: p.popularity,
        target: 13,
        summary: `Pow:${String(p.power)}==0 Pop:${String(p.popularity)}/13 W:${String(workers)}/5`,
      };
    },
  },
  {
    id: 19,
    name: "Shoreline",
    description: "Control at least 5 territories surrounding a single Lake.",
    evaluate: (state, seat) => {
      let best = 0;
      for (const hex of BOARD_HEXES) {
        if (hex.terrain === "lake") {
          const count = countSurroundingControlled(state, seat, hex.id);
          if (count > best) best = count;
        }
      }
      return {
        satisfied: best >= 5,
        current: best,
        target: 5,
        summary: `${String(best)}/5 around a Lake`,
      };
    },
  },
  {
    id: 20,
    name: "Constructive",
    description:
      "Have at least 3 Structures, at least 7 Popularity, and 0 deployed Mechs.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const structures = getPlayerBuiltStructures(state, seat).length;
      const mechs = getPlayerDeployedUnits(state, seat, "mech").length;
      return {
        satisfied: structures >= 3 && p.popularity >= 7 && mechs === 0,
        current: structures,
        target: 3,
        summary: `Struct:${String(structures)}/3 Pop:${String(p.popularity)}/7 Mechs:${String(mechs)}==0`,
      };
    },
  },
  {
    id: 21,
    name: "Hoarder",
    description: "Control at least 9 of any one type of Resource.",
    evaluate: (state, seat) => {
      const res = getControlledResources(state, seat);
      const counts = { food: 0, wood: 0, metal: 0, oil: 0 };
      for (const r of res) {
        counts[r.type]++;
      }
      const best = Math.max(counts.food, counts.wood, counts.metal, counts.oil);
      return {
        satisfied: best >= 9,
        current: best,
        target: 9,
        summary: `${String(best)}/9 of one resource`,
      };
    },
  },
  {
    id: 22,
    name: "Technological Superiority",
    description: "Have a Factory card and 0 Upgrades.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const hasFactory = p.factoryCardId !== null;
      const satisfied = hasFactory && p.upgradesDone.length === 0;
      return {
        satisfied,
        current: satisfied ? 1 : 0,
        target: 1,
        summary: `Factory:${hasFactory ? "yes" : "no"} Upgrades:${String(p.upgradesDone.length)}==0`,
      };
    },
  },
  {
    id: 23,
    name: "Overwhelming Force",
    description: "Have at least 8 Combat Cards and at least 1 Combat Star.",
    evaluate: (state, seat) => {
      const p = getPlayerOrFail(state, seat);
      const hasCombatStar = p.stars.includes("combat");
      const cards = p.combatCardIds.length;
      return {
        satisfied: cards >= 8 && hasCombatStar,
        current: cards,
        target: 8,
        summary: `Cards:${String(cards)}/8 CombatStar:${hasCombatStar ? "yes" : "no"}`,
      };
    },
  },
];
