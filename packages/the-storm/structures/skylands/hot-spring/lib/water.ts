/** Pools that hold their water, vents that steam, and what both are made of. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Cell } from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** Mineral crust: cream and brown, in streaks, as if it had run down and set. */
export function crust(ctx: BuildContext): Material {
  return (x, y, z) => {
    const run = ctx.noise(x * 2 + 40, z * 2 + y * 0.4, { scale: 2.6 });
    if (run > 0.63) return "dripstone_block";
    return run > 0.47 ? "calcite" : "bone_block[axis=y]";
  };
}

/** Turns the bone-white streaks that end in the open into plain crust. */
export function cap(ctx: BuildContext, bounds: Bounds): void {
  for (const [x, y, z] of cellsIn(bounds)) {
    const over = ctx.get(x, y + 1, z);
    const open =
      over === ctx.KEEP ? y >= -1 : /air$|water|light|lantern/u.test(over);
    if (open && ctx.get(x, y, z).includes("bone_block"))
      ctx.set(x, y, z, "calcite");
  }
}

/** The coloured beds that minerals and algae lay down, deep to shallow. */
const BEDS = [
  "cyan_terracotta",
  "prismarine",
  "yellow_terracotta",
  "orange_terracotta",
];

/**
 * A pool over every column where `depth` is above 0, its surface at `top`. Bed
 * and banks are written whole first, so the water cannot get out. The bank is
 * `lip`, level with the water's top.
 */
export function pool(
  ctx: BuildContext,
  bounds: readonly [x0: number, z0: number, x1: number, z1: number],
  depth: (x: number, z: number) => number,
  { top, lip }: { top: number; lip: Material },
): void {
  const [x0, z0, x1, z1] = bounds;
  const deep = (x: number, z: number): number =>
    Math.min(3, Math.floor(depth(x, z)));
  for (const [x, , z] of cellsIn([x0, 0, z0, x1, 0, z1])) {
    const d = deep(x, z);
    if (d > 0) {
      for (let i = 0; i < d; i += 1) ctx.set(x, top - i, z, "water");
      ctx.set(x, top - d, z, BEDS[3 - d] ?? "calcite");
      ctx.fill({ x, y: top + 1, z, w: 1, h: 2, d: 1 }, ctx.AIR);
      continue;
    }
    const beside = Math.max(0, ...SIDES.map(([a, b]) => deep(x + a, z + b)));
    if (beside > 0)
      ctx.fill({ x, y: top - beside, z, w: 1, h: beside + 1, d: 1 }, lip);
  }
}

/** Warm air rising through the water: soul sand sends up a stream of bubbles. */
export function bubbles(
  ctx: BuildContext,
  [x, y, z]: Cell,
  deep: number,
): void {
  ctx.set(x, y - deep, z, "soul_sand");
  ctx.set(x, y - deep - 1, z, "calcite");
  for (let i = 0; i < deep; i += 1)
    ctx.set(x, y - i, z, "bubble_column[drag=false]");
}

/**
 * A vent: a chimney of crust `tall` blocks over `y` with a fire at the bottom.
 * Hay under the fire makes the steam rise high. Nobody can step on the fire.
 */
export function vent(ctx: BuildContext, [x, y, z]: Cell, tall: number): void {
  const wall = crust(ctx);
  for (const [dx, dy, dz] of cellsIn([-1, -2, -1, 1, tall - 1, 1])) {
    const corner = Math.abs(dx) + Math.abs(dz) === 2;
    if (corner && dy > tall - 3) continue;
    ctx.set(x + dx, y + dy, z + dz, wall);
  }
  ctx.fill({ x, y: y - 1, z, w: 1, h: tall + 1, d: 1 }, ctx.AIR);
  ctx.set(x, y - 2, z, "hay_block");
  ctx.set(x, y - 1, z, "campfire[lit=true,signal_fire=true]");
  ctx.set(x, y + tall - 1, z, "waxed_oxidized_copper_bars");
  for (const [a, b] of SIDES)
    ctx.set(
      x + a,
      y + tall - 1,
      z + b,
      ctx.mat.stairs("diorite_stairs", {
        ascend: a === 0 ? (b > 0 ? "back" : "front") : a > 0 ? "left" : "right",
      }),
    );
}

/** Cuts away the ground in `bounds` down to its lowest level. */
export function cut(
  ctx: BuildContext,
  bounds: Bounds,
  inside: (x: number, y: number, z: number) => boolean,
): void {
  for (const [x, y, z] of cellsIn(bounds))
    if (inside(x, y, z)) ctx.set(x, y, z, ctx.AIR);
}

/** Towels, soap and a stool: someone keeps this place up. */
export function bathThings(ctx: BuildContext, [x, y, z]: Cell): void {
  ctx.set(x, y, z, "barrel[facing=up]");
  ctx.set(x, y + 1, z, "white_carpet");
  ctx.set(x + 1, y, z, "spruce_stairs[facing=north]");
}
