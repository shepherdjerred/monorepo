/** What the observatory is made of, and the sizes that its parts share. */
import type { Brush, Cell } from "./paint.ts";

export const COPPER = "waxed_copper_block";
export const CUT = "waxed_cut_copper";
export const GREEN = "waxed_oxidized_cut_copper";
export const PALE = "smooth_sandstone";
export const DARK = "polished_deepslate";
export const BULB = "waxed_copper_bulb[lit=true]";

/** Outer and inner radius of the drum. */
export const DRUM = 14;
export const ROOM = 12;
/** Floors: the y of the blocks you stand on. */
export const HALL = 5;
export const MIDDLE = 15;
export const LOFT = 26;

/** Warm masonry in courses, a little uneven. */
export function masonry(b: Brush, { x, y, z }: Cell): string {
  if (y % 5 === 0) return PALE;
  const c = b.chance(x, y, z);
  if (c < 0.12) return "sandstone";
  return c < 0.55 ? "cut_sandstone" : PALE;
}

/** The darker stone of the plinth. */
export function rubble(b: Brush, { x, y, z }: Cell): string {
  const c = b.chance(x, y, z);
  if (c < 0.15) return "andesite";
  return c < 0.3 ? "polished_andesite" : "stone_bricks";
}

/**
 * Invisible light on every ledge in the open air, so that nothing spawns.
 * `mine` keeps a part from lighting cells that belong to another.
 */
export function glow(
  b: Brush,
  [low, high]: readonly [number, number],
  mine: (x: number, y: number, z: number) => boolean = () => true,
): void {
  const open = (x: number, y: number, z: number) =>
    b.free(x, y, z) && b.free(x, y + 1, z) && b.solid(x, y - 1, z);
  b.paint({ x: [-7, 7], y: [low, high], z: [-7, 7] }, (c) => {
    const [x, y, z] = [c.x * 3, c.y, c.z * 3];
    if (mine(x, y, z) && open(x, y, z)) b.put(x, y, z, "light[level=15]");
    return null;
  });
}
