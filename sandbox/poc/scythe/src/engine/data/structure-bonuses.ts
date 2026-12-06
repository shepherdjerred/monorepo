import type { StructureBonusId } from "#engine/types/effects.ts";

export type StructureBonusDef = {
  readonly id: StructureBonusId;
  readonly name: string;
  readonly description: string;
  readonly payouts: readonly StructurePayout[];
};

/** Upper end of each printed range and the total end-game coins at that tier. */
export type StructurePayout = readonly [maxCount: number, coins: number];
const PER_STRUCTURE: readonly StructurePayout[] = [
  [1, 2],
  [2, 4],
  [3, 6],
  [4, 9],
];
const ADJACENT_SEVEN: readonly StructurePayout[] = [
  [1, 2],
  [3, 4],
  [5, 6],
  [7, 9],
];

export const STRUCTURE_BONUSES: Readonly<
  Record<StructureBonusId, StructureBonusDef>
> = {
  adjacent_tunnels: {
    id: "adjacent_tunnels",
    name: "Adjacent to Tunnels",
    description:
      "Count each printed tunnel next to one of your structures once, including across rivers.",
    payouts: [
      [1, 2],
      [3, 4],
      [5, 6],
      [6, 9],
    ],
  },
  adjacent_lakes: {
    id: "adjacent_lakes",
    name: "Adjacent to Lakes",
    description: "Count each lake next to one of your structures once.",
    payouts: ADJACENT_SEVEN,
  },
  adjacent_encounters: {
    id: "adjacent_encounters",
    name: "Adjacent to Encounters",
    description:
      "Count each encounter territory next to one of your structures once, even after its token has been claimed.",
    payouts: ADJACENT_SEVEN,
  },
  on_tunnels: {
    id: "on_tunnels",
    name: "Structures on Tunnels",
    description: "Count your structures on territories with a printed tunnel.",
    payouts: [
      [1, 2],
      [2, 4],
      [4, 6],
    ],
  },
  on_farms_tundras: {
    id: "on_farms_tundras",
    name: "Structures on Farms or Tundras",
    description: "Count your structures on farms and tundras.",
    payouts: PER_STRUCTURE,
  },
  inline_structures: {
    id: "inline_structures",
    name: "Structures in a Straight Line",
    description:
      "Count your longest unbroken straight row of structures. Rivers can cross the row.",
    payouts: PER_STRUCTURE,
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

export function structureBonusPayouts(
  id: StructureBonusId,
  printed: boolean,
): readonly StructurePayout[] {
  return printed ? STRUCTURE_BONUSES[id].payouts : PER_STRUCTURE;
}

export function scoreStructureBonusCount(
  id: StructureBonusId,
  count: number,
  printed: boolean,
): number {
  if (count <= 0) return 0;
  let coins = 0;
  for (const [max, payout] of structureBonusPayouts(id, printed)) {
    coins = payout;
    if (count <= max) break;
  }
  return coins;
}
