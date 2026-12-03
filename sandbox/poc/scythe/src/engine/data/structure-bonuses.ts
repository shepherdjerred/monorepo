import type { StructureBonusId } from "#engine/types/effects.ts";

export type StructureBonusDef = {
  readonly id: StructureBonusId;
  readonly name: string;
  readonly description: string;
};

export const STRUCTURE_BONUS_TIERS: readonly [0, 2, 4, 6, 9] = [0, 2, 4, 6, 9];

export const STRUCTURE_BONUSES: Readonly<
  Record<StructureBonusId, StructureBonusDef>
> = {
  adjacent_tunnels: {
    id: "adjacent_tunnels",
    name: "Adjacent to Tunnels",
    description:
      "Count unique Tunnel territories adjacent to at least one of your Structures.",
  },
  adjacent_lakes: {
    id: "adjacent_lakes",
    name: "Adjacent to Lakes",
    description:
      "Count unique Lake hexes adjacent to at least one of your Structures.",
  },
  adjacent_encounters: {
    id: "adjacent_encounters",
    name: "Adjacent to Encounters",
    description:
      "Count unique initial-Encounter territories adjacent to at least one of your Structures.",
  },
  on_tunnels: {
    id: "on_tunnels",
    name: "Structures on Tunnels",
    description: "Count your Structures built on Tunnel territories.",
  },
  on_farms_tundras: {
    id: "on_farms_tundras",
    name: "Structures on Farms or Tundras",
    description: "Count your Structures built on Farm or Tundra territories.",
  },
  inline_structures: {
    id: "inline_structures",
    name: "Structures in a Straight Line",
    description:
      "Maximum number of your Structures lying along a single straight hex-grid line.",
  },
};

export const BASE_STRUCTURE_BONUS_IDS: readonly StructureBonusId[] = [
  "adjacent_tunnels",
  "adjacent_lakes",
  "adjacent_encounters",
  "on_tunnels",
  "on_farms_tundras",
  "inline_structures",
];

export function scoreStructureBonusCount(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 2;
  if (count === 2) return 4;
  if (count === 3) return 6;
  return 9;
}
