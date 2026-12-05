import type {
  FactionId,
  HexId,
  MechAbilityId,
  TerrainId,
} from "#engine/types/state.ts";

export type FactionDef = {
  readonly id: FactionId;
  readonly name: string;
  readonly factionAbilityName: string;
  readonly factionAbilityDescription: string;
  readonly startingPower: number;
  readonly startingCombatCards: number;
  readonly homeBaseHexId: HexId;
  readonly startingWorkerHexIds: readonly [HexId, HexId];
  readonly riverwalkTerrains: readonly [TerrainId, TerrainId];
  readonly mechAbilities: readonly [
    MechAbilityId,
    MechAbilityId,
    MechAbilityId,
    MechAbilityId,
  ];
  readonly colorHex: string;
};

export const FACTIONS: Readonly<Record<FactionId, FactionDef>> = {
  polania: {
    id: "polania",
    name: "Republic of Polania",
    factionAbilityName: "Meander",
    factionAbilityDescription:
      "Pick up to 2 options per Encounter card (in either order).",
    startingPower: 2,
    startingCombatCards: 3,
    homeBaseHexId: "hex_0_3",
    startingWorkerHexIds: ["hex_1_3", "hex_0_4"],
    riverwalkTerrains: ["mountain", "village"],
    mechAbilities: ["riverwalk", "submerge", "camaraderie", "speed"],
    colorHex: "#d8d6cf",
  },
  saxony: {
    id: "saxony",
    name: "Saxony Empire",
    factionAbilityName: "Dominate",
    factionAbilityDescription:
      "No limit on Combat Stars or Objective Stars; may complete both Objectives.",
    startingPower: 1,
    startingCombatCards: 4,
    homeBaseHexId: "hex_0_7",
    startingWorkerHexIds: ["hex_0_6", "hex_1_7"],
    riverwalkTerrains: ["mountain", "forest"],
    mechAbilities: ["riverwalk", "underpass", "disarm", "speed"],
    colorHex: "#2c3138",
  },
  crimea: {
    id: "crimea",
    name: "Crimean Khanate",
    factionAbilityName: "Coercion",
    factionAbilityDescription:
      "Once per turn, spend 1 Combat Card as any 1 Resource.",
    startingPower: 5,
    startingCombatCards: 0,
    homeBaseHexId: "hex_2_8",
    startingWorkerHexIds: ["hex_3_7", "hex_3_8"],
    riverwalkTerrains: ["farm", "tundra"],
    mechAbilities: ["riverwalk", "wayfare", "scout", "speed"],
    colorHex: "#d6a42b",
  },
  rusviet: {
    id: "rusviet",
    name: "Rusviet Union",
    factionAbilityName: "Relentless",
    factionAbilityDescription:
      "May choose the same Player Mat section on consecutive turns (including Factory).",
    startingPower: 3,
    startingCombatCards: 2,
    homeBaseHexId: "hex_7_3",
    startingWorkerHexIds: ["hex_6_3", "hex_6_4"],
    riverwalkTerrains: ["farm", "village"],
    mechAbilities: ["riverwalk", "township", "peoples_army", "speed"],
    colorHex: "#b8352b",
  },
  nordic: {
    id: "nordic",
    name: "Nordic Kingdoms",
    factionAbilityName: "Swim",
    factionAbilityDescription: "Workers may cross rivers.",
    startingPower: 4,
    startingCombatCards: 1,
    homeBaseHexId: "hex_4_0",
    startingWorkerHexIds: ["hex_4_1", "hex_5_1"],
    riverwalkTerrains: ["mountain", "forest"],
    mechAbilities: ["riverwalk", "seawalk", "artillery", "speed"],
    colorHex: "#31689b",
  },
};

export const BASE_FACTION_IDS: readonly FactionId[] = [
  "polania",
  "saxony",
  "crimea",
  "rusviet",
  "nordic",
];
