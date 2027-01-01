/** Two vast legs and the belt, broken off above it. The rest is long gone. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { carve, limb, overlay, PALE, PATINA, rubble } from "./stone.ts";

const SIDES = [-1, 1] as const;

function legs(ctx: BuildContext): void {
  for (const side of SIDES) {
    // One foot is forward: the figure was walking when it was carved.
    const step = side < 0 ? 1.6 : -1;
    const leg: Pose = { at: [side * 3, 1, -1] };
    carve(ctx, leg, limb([0, 0, step], [0, 4.5, step * 0.8], [1.5, 1.5]));
    carve(ctx, leg, limb([0, 4.5, step * 0.8], [side * -0.8, 9, 0], [1.6, 2]));
    carve(
      ctx,
      leg,
      (u, v, w) =>
        Math.abs(u) < 1.6 &&
        v < 1.5 - (w - step) * 0.25 &&
        w > step - 1.5 &&
        w < step + 4,
    );
    overlay(ctx, leg, {
      inside: (u, v, w) =>
        Math.abs(v - 5) < 0.5 && Math.hypot(u, w - step * 0.8) < 2.1,
      kit: PATINA,
    });
  }
}

/** The belt, with the maker's ring for a buckle, and the jagged break. */
function belt(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-4, 9, -3, 4, 13, 1])) {
    const inside = (x / 4.6) ** 2 + ((z + 1) / 2.6) ** 2 < 1;
    const top = 11.6 + (ctx.noise(x * 2 + 9, z * 2, { scale: 2 }) - 0.5) * 5;
    if (inside && (y < 11 || y < top)) ctx.set(x, y, z, PALE.full);
  }
  for (const [x, , z] of cellsIn([-5, 10, -4, 5, 10, 2]))
    if ((x / 4.7) ** 2 + ((z + 1) / 2.7) ** 2 < 1)
      ctx.set(x, 10, z, PATINA.full);
  porthole(ctx, [0, 10, 1], "front", "waxed_copper_bulb[lit=true]");
}

export function standingLegs(ctx: BuildContext): void {
  ctx.fill({ x: -6, y: 0, z: -5, w: 13, h: 1, d: 10 }, "stone_bricks");
  for (const [x, , z] of cellsIn([-7, 0, -6, 7, 0, 5]))
    if (ctx.get(x, 0, z) === ctx.KEEP)
      ctx.set(x, 0, z, "stone_brick_slab[type=bottom]");
  legs(ctx);
  belt(ctx);
  // Between the feet, out of the wind, pilgrims leave things.
  ctx.set(0, 1, -3, "barrel[facing=south]");
  ctx.set(0, 2, -3, "stone_brick_slab[type=bottom]");
  ctx.set(1, 1, -3, "potted_poppy");
  lantern(ctx, [-1, 1, -3], false);
  lantern(ctx, [0, 8, 0], true);
  // A forearm, half under the turf.
  const arm: Pose = { at: [5, 0, 7] };
  carve(ctx, arm, limb([-3, 0, 0], [1.5, 0.2, 0.6], [1.3, 0.9]));
  rubble(ctx, [
    [-8, 0, 2],
    [-5, 0, 7],
    [8, 0, -3],
    [-3, 0, 8],
    [-8, 0, -6],
  ]);
}
