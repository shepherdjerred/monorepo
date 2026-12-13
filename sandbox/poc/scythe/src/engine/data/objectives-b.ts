import { BOARD_HEXES, FACTORY_HEX_ID, getHexDef } from "#engine/data/board.ts";
import {
  countSurroundingControlled,
  getCharacterHexId,
  getPlayerOrFail,
  type ObjectiveCardDef,
} from "#engine/data/objectives-a.ts";
import {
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
    description:
      "Group 6 of your pieces on one territory. Characters, workers, mechs and structures count.",
    evaluate: (state, seat) => {
      const counts = new Map<string, number>();
      const pieces = [
        ...getPlayerDeployedUnits(state, seat),
        ...getPlayerBuiltStructures(state, seat),
      ];
      for (const piece of pieces) {
        if (
          piece.location !== null &&
          getHexDef(piece.location).terrain !== "home"
        ) {
          counts.set(piece.location, (counts.get(piece.location) ?? 0) + 1);
        }
      }
      const current = Math.max(0, ...counts.values());
      return {
        satisfied: current >= 6,
        current,
        target: 6,
        summary: `Largest group: ${String(current)} of 6 pieces on one territory`,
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
      const missingResources = ["food", "wood", "metal", "oil"].filter(
        (type) => !res.some((r) => r.type === type),
      );
      const hasAllRes = missingResources.length === 0;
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
        summary: [
          hasAllRes
            ? "All four resources controlled"
            : "Resources needed: " + missingResources.join(", "),
          hasUpgrade ? "Upgrade complete" : "Upgrade needed",
          hasMech ? "Mech deployed" : "Mech needed",
          hasStruct ? "Structure built" : "Structure needed",
          hasRecruit ? "Recruit enlisted" : "Recruit needed",
        ].join(" · "),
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
        summary: `Match the counts: ${String(recruits)} recruits and ${String(workers)} workers`,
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
        summary: `Mechs ${String(mechs)} (need exactly 1) · Workers ${String(workers)} (need exactly 1) · Resources ${String(resources)} of 5`,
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
        summary: `Power ${String(p.power)} (need 0) · Popularity ${String(p.popularity)} of 13 · Workers ${String(workers)} of 5`,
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
        summary: `Structures ${String(structures)} of 3 · Popularity ${String(p.popularity)} of 7 · Mechs ${String(mechs)} (need 0)`,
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
        summary: `${hasFactory ? "Factory card held" : "Need a Factory card"} · Upgrades ${String(p.upgradesDone.length)} (need 0)`,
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
        summary: `Combat cards ${String(cards)} of 8 · ${hasCombatStar ? "Combat star earned" : "No combat star"}`,
      };
    },
  },
];
