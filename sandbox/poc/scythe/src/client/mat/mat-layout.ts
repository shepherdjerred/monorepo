import type { PlayerMatId, TopActionId } from "#engine/types/state.ts";
import type { SourceSocket } from "#engine/rules/mat-upgrades.ts";

// Pixel centers on the unobstructed English faces (1619 × 638 and 1446 × 522).
export const COLUMN_EDGES = [25, 426, 818, 1212, 1600] as const;
export const RECRUIT_X = [367, 759, 1153, 1548] as const;
export const COST_X: Record<PlayerMatId, readonly (readonly number[])[]> = {
  industrial: [[246], [588, 639], [1026], [1420, 1468]],
  engineering: [[246], [633, 683], [974, 1026], [1420]],
  mechanical: [[251], [588, 639], [1026], [1420, 1468]],
  patriotic: [[], [586, 636, 686], [1026, 1076], [1420]],
  agricultural: [[], [633, 683], [1026, 1076], [1366, 1415]],
};
const SOCKET_CENTERS: Record<
  PlayerMatId,
  Record<SourceSocket, readonly [number, number]>
> = {
  industrial: {
    power: [245, 133],
    card: [384, 133],
    produce: [662, 148],
    move: [1026, 57],
    coin: [1167, 57],
    trade: [1496, 134],
  },
  engineering: {
    power: [1040, 133],
    card: [1181, 133],
    produce: [260, 148],
    move: [1416, 57],
    coin: [1559, 57],
    trade: [713, 134],
  },
  mechanical: {
    power: [648, 133],
    card: [788, 133],
    produce: [1451, 148],
    move: [1026, 57],
    coin: [1167, 57],
    trade: [313, 134],
  },
  patriotic: {
    power: [648, 133],
    card: [788, 133],
    produce: [1451, 148],
    move: [235, 57],
    coin: [375, 57],
    trade: [1114, 134],
  },
  agricultural: {
    power: [1435, 133],
    card: [1575, 133],
    produce: [1056, 148],
    move: [235, 57],
    coin: [376, 57],
    trade: [713, 134],
  },
};
export function topCenter(mat: PlayerMatId, socket: SourceSocket) {
  return SOCKET_CENTERS[mat][socket];
}
export const STRUCTURE_FOR: Record<
  TopActionId,
  "mill" | "monument" | "armory" | "mine"
> = {
  produce: "mill",
  move_gain: "mine",
  trade: "armory",
  bolster: "monument",
};
export function structureCenter(
  mat: PlayerMatId,
  action: TopActionId,
): readonly [number, number] {
  const src = SOCKET_CENTERS[mat];
  switch (action) {
    case "move_gain":
      return [src.move[0] - 82, 134];
    case "bolster":
      return [src.power[0] - 79, 221];
    case "trade":
      return [src.trade[0] - 175, 219];
    case "produce":
      return [src.produce[0] + 87, 154];
  }
}
