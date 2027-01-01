/** The hollow itself: every open cell below the surface, and its room. */
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { bearing, polar } from "./timber.ts";
import type { Chamber } from "./plan.ts";

export type Space = Chamber | "well" | "way" | "cavern" | "burrow" | "heart";
export type Hollow = {
  at: (x: number, y: number, z: number) => Space | undefined;
};

/** Feet heights of each floor. */
export const ROOM = -9;
export const LEDGE = -17;
export const ARENA = -27;
export const HEART = -37;
/** Edge of the arena, and the outer wall of the cavern. */
export const PIT = 13.8;
export const WALL = 19.7;
/** Bearings where the winding path starts to drop and where it ends. */
export const DROP = [20, 285] as const;
/** Burrows the waves come out of: [bearing, feet, height]. */
export const LOW_BURROWS = [
  [60, ARENA, 4],
  [112, ARENA, 4],
  [168, ARENA, 3],
  [307, ARENA, 4],
] as const;
export const HIGH_BURROWS = [138, 228] as const;

/** Feet height of the path at a bearing, in half blocks. */
export function pathAt(degrees: number): number {
  const [from, to] = DROP;
  const t = Math.min(1, Math.max(0, (degrees - from) / (to - from)));
  return LEDGE - Math.round(t * (LEDGE - ARENA) * 2) / 2;
}

/** The stair from the second room comes down along the back wall. */
export const onStair = (x: number, z: number): boolean =>
  x >= 2 && x <= 10 && z >= -17 && z <= -13;
export const stairAt = (x: number): number => x - 19;

/** Feet height of whatever stands round the arena here. */
export function terraceAt(x: number, z: number): number {
  if (onStair(x, z)) return stairAt(x);
  if (x >= 0 && x < 2 && z < 0) return LEDGE;
  const b = bearing(x, z);
  return b > DROP[1] ? LEDGE - 4 : pathAt(b);
}

const inCavern = (x: number, y: number, z: number): boolean => {
  const r = Math.hypot(x, z);
  const roof = -13 - Math.round(Math.max(0, r - 8) / 6);
  if (r >= WALL || y > roof) return false;
  return (r < PIT && !onStair(x, z)) || y >= Math.floor(terraceAt(x, z));
};

/** Cells within `half` of a straight tunnel out from the middle. */
function inBurrow(
  x: number,
  z: number,
  degrees: number,
  reach: readonly [number, number],
): number {
  const [dx, dz] = polar(degrees, 1);
  const along = x * dx + z * dz;
  return along < reach[0] || along > reach[1]
    ? Infinity
    : Math.abs(x * dz - z * dx);
}

export function dig(rooms: readonly [Chamber, Chamber]): Hollow {
  const cells = new Map<string, Space>();
  const open = (
    bounds: Bounds,
    space: Space,
    where: (x: number, y: number, z: number) => boolean = () => true,
  ): void => {
    for (const [x, y, z] of cellsIn(bounds))
      if (where(x, y, z)) cells.set([x, y, z].join(","), space);
  };
  const burrow = (
    degrees: number,
    [feet, height]: readonly [number, number],
    reach: readonly [number, number],
  ): void => {
    open([-22, feet, -22, 22, feet + height - 1, 22], "burrow", (x, y, z) => {
      const off = inBurrow(x, z, degrees, reach);
      return off < (y === feet + height - 1 ? 1 : 1.7);
    });
  };

  open([-20, ARENA, -20, 20, -13, 20], "cavern", inCavern);
  for (const [b, feet, height] of LOW_BURROWS)
    burrow(b, [feet, height], [12, 20.5]);
  for (const b of HIGH_BURROWS)
    burrow(b, [Math.floor(pathAt(b)), 4], [18, 21.6]);

  // The view from the hall's floor down into the cavern.
  open([-3, -12, -3, 3, -2, 3], "well", (x, _y, z) => Math.hypot(x, z) < 3.4);

  // From the hall down the back of the trunk to the first room.
  for (let x = 3; x >= -5; x -= 1)
    open([x, x - 4, -8, x, Math.min(-1, x + 1), -6], "way");
  open([-9, ROOM, -8, -6, ROOM + 3, -6], "way");
  // From the first room to the second, past the front of the well.
  open(
    [-10, ROOM, 9, 10, ROOM + 3, 11],
    "way",
    (_x, y, z) => y < ROOM + 3 || z === 10,
  );
  // From the second room down into the cavern.
  open([9, ROOM, -16, 12, ROOM + 3, -8], "way");
  for (let x = 9; x >= 2; x -= 1)
    open([x, stairAt(x), -16, x, stairAt(x) + 3, -14], "way");

  // The gate to the heart, and two flights under the path.
  open(
    [-2, ARENA, -18, 2, ARENA + 4, -12],
    "way",
    (x, y) => y < ARENA + 4 || Math.abs(x) < 2,
  );
  for (let k = 1; k <= 5; k += 1) {
    open([-2 - k, ARENA - k, -17, -2 - k, ARENA - k + 3, -15], "way");
    open([-10, ARENA - 5 - k, -15 + k, -8, ARENA - 2 - k, -15 + k], "way");
  }
  open([-10, ARENA - 5, -17, -8, ARENA - 2, -15], "way");
  open([-10, HEART, -9, -8, HEART + 3, -6], "way");

  for (const [k, room] of rooms.entries()) {
    const m = k * 2 - 1;
    open([-21, ROOM, -11, 21, -4, 11], room, (x, y, z) => {
      const d = Math.hypot((x * m - 13) / 7.6, z / 11);
      return d < 1 && Math.hypot(x, z) < 21 && y <= -4 - Math.floor(d ** 4 * 2);
    });
  }
  open([-11, HEART, -11, 11, HEART + 7, 11], "heart", (x, y, z) => {
    const r = Math.hypot(x, z);
    return r < 10.6 * Math.sqrt(1 - ((y - HEART) / 9) ** 2);
  });
  return { at: (x, y, z) => cells.get([x, y, z].join(",")) };
}
