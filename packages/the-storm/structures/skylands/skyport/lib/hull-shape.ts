/** The airship hull's lines, shared by everything built into it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { empty } from "./style.ts";

export const STERN = -19;
export const BOW = 20;
const DEPTH = 7.5;
export const CABIN = { from: -18, to: -8 };

/** Top of the bulwark: swept up fore and aft. */
export function sheer(z: number): number {
  if (z < CABIN.to + 0.9) return 6;
  return 1 + 4 * Math.max(0, z / BOW) ** 2.2;
}

/** Half breadth of the hull at a height; negative outside it. */
export function breadth(y: number, z: number): number {
  const top = sheer(z);
  if (y > top) return -1;
  // The stem rakes forward and the stern post aft as they rise.
  const rise = (y + DEPTH) / (top + DEPTH);
  if (rise <= 0) return -1;
  const bow = BOW - 7 * (1 - rise) ** 1.6;
  const stern = STERN + 4 * (1 - rise) ** 1.4;
  if (z > bow || z < stern) return -1;
  const mid = -2;
  const t = z > mid ? (z - mid) / (bow - mid) : (mid - z) / (mid - stern);
  const plan = z > mid ? 1 - t ** 2.5 : 1 - 0.42 * t ** 2.2;
  return 5.6 * plan * rise ** 0.42;
}

export const inHull = (x: number, y: number, z: number): boolean =>
  Math.abs(x - 0.5) < breadth(y, z);

/** An empty cell inside the hull. */
export const hollow = (
  ctx: BuildContext,
  x: number,
  y: number,
  z: number,
): boolean => inHull(x + 0.5, y + 0.5, z + 0.5) && empty(ctx, x, y, z);
