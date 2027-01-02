/** The crater: one wide round pool, and a pavilion on the rock in its middle. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  dome,
  lineRock,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  cutCopper,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bathThings, bubbles, crust, cut, pool, vent } from "./water.ts";

const TOP = -3;
/** The island stands a little left of the middle. */
const ISLE = [-1, -1] as const;

const isle = (x: number, z: number): number =>
  Math.hypot(x - ISLE[0], z - ISLE[1]);

function basin(ctx: BuildContext): void {
  const wall = crust(ctx);
  const rim = (x: number, z: number): number =>
    8.3 + (ctx.noise(x * 2, z * 2, { scale: 4 }) - 0.5) * 1.6;
  cut(
    ctx,
    [-9, TOP + 1, -9, 9, -1, 9],
    (x, y, z) => Math.hypot(x, z) < rim(x, z) - (y === -2 ? 0.9 : 0),
  );
  pool(
    ctx,
    [-8, -8, 8, 8],
    (x, z) => (isle(x, z) < 3.4 ? 0 : 7.2 - Math.hypot(x, z)),
    { top: TOP, lip: wall },
  );
  // A walk of crust all round the water, and the island above it.
  for (const [x, , z] of cellsIn([-9, 0, -9, 9, 0, 9]))
    if (isle(x, z) < 3.4)
      ctx.fill(
        { x, y: -6, z, w: 1, h: 5, d: 1 },
        isle(x, z) < 2.5 ? "stone_bricks" : wall,
      );
  lineRock(ctx, [-9, -7, -9, 9, -1, 9], wall);
  // The raised lip, broken where the steps come down at the front.
  for (const [x, , z] of cellsIn([-9, 0, -9, 9, 0, 9])) {
    const r = Math.hypot(x, z);
    if (r < 8 || r > 9.3 || (Math.abs(x) < 3 && z > 0)) continue;
    const h = Math.round(ctx.noise(x * 2, z * 2, { scale: 4 }) * 2.6);
    if (h > 0 && ctx.get(x, -1, z) !== ctx.AIR)
      ctx.fill({ x, y: -1, z, w: 1, h: h + 1, d: 1 }, wall);
  }
}

function wayIn(ctx: BuildContext): void {
  for (const x of [-1, 0, 1]) {
    ctx.fill({ x, y: -1, z: 7, w: 1, h: 2, d: 3 }, ctx.AIR);
    ctx.set(x, -1, 9, "stone_brick_stairs[facing=south]");
    ctx.fill({ x, y: -2, z: 9, w: 1, h: 1, d: 1 }, "stone_bricks");
    ctx.set(x, -2, 8, "stone_brick_stairs[facing=south]");
    ctx.set(x, -3, 8, "stone_bricks");
    ctx.set(x, -2, 7, ctx.AIR);
    ctx.set(x, -3, 7, "stone_bricks");
  }
  // A plank walk to the island: slabs on posts, just over the water.
  ctx.fill({ x: 0, y: -2, z: 3, w: 1, h: 1, d: 4 }, "spruce_slab[type=bottom]");
  ctx.fill(
    { x: -1, y: -2, z: 3, w: 1, h: 1, d: 4 },
    "spruce_slab[type=bottom]",
  );
  for (const z of [4, 6])
    ctx.fill(
      { x: 1, y: -3, z, w: 1, h: 2, d: 1 },
      "spruce_fence[waterlogged=false]",
    );
  for (const z of [4, 6]) {
    ctx.fill({ x: 1, y: -5, z, w: 1, h: 3, d: 1 }, "stripped_spruce_log");
    ctx.set(1, -2, z, "spruce_fence");
  }
  lantern(ctx, [1, -1, 6], false);
}

function pavilion(ctx: BuildContext): void {
  const [x, z] = ISLE;
  for (const dx of [-2, 2])
    for (const dz of [-2, 2])
      ctx.fill(
        { x: x + dx, y: -1, z: z + dz, w: 1, h: 4, d: 1 },
        "stripped_spruce_log",
      );
  ctx.fill({ x: x - 2, y: 3, z: z - 2, w: 5, h: 1, d: 5 }, "spruce_planks");
  ctx.fill(
    { x: x - 1, y: 3, z: z - 1, w: 3, h: 1, d: 3 },
    "stripped_dark_oak_log[axis=x]",
  );
  dome(
    ctx,
    [x, 4, z],
    { r: 4.2, rise: 3.6, power: 1.3 },
    cutCopper("waxed_oxidized"),
  );
  lantern(ctx, [x, 2, z], true);
  ctx.fill(
    { x: x - 2, y: -1, z: z - 1, w: 1, h: 1, d: 3 },
    "spruce_stairs[facing=west]",
  );
  bathThings(ctx, [x, -1, z - 2]);
  ctx.set(x + 2, -1, z, "chest[facing=west,type=single]");
}

export function crater(ctx: BuildContext): void {
  basin(ctx);
  wayIn(ctx);
  pavilion(ctx);
  bubbles(ctx, [5, TOP, 1], 2);
  bubbles(ctx, [-2, TOP, -6], 1);
  vent(ctx, [6, 0, -6], 4);
  vent(ctx, [-7, 0, 5], 3);
}
