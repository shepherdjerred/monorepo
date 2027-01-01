/**
 * A wrecked glider. Mount `plot`, box x and z -7 to 7, y -3 to 7.
 *
 * Four crashes, dealt to seeds 1 to 4: stopped by a boulder with its tail off,
 * cartwheeled onto a wingtip, slid in on its belly with a wing torn off, and
 * caught whole on top of a rock. In each the pilot got out, and left the cargo.
 */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  footings,
  hideLights,
  lantern,
  porthole,
  variant,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { body, wing } from "./lib/craft.ts";
import { crumpled, perched } from "./lib/rocks.ts";

/** Ground torn open where the glider slid: bare earth one block down. */
function furrow(
  ctx: BuildContext,
  from: number,
  to: number,
  line: (z: number) => number,
): void {
  for (let z = from; z <= to; z += 1) {
    const middle = Math.round(line(z));
    for (let x = middle - 1; x <= middle + 1; x += 1) {
      ctx.set(x, -1, z, ctx.AIR);
      ctx.set(x, -2, z, "coarse_dirt");
      ctx.set(x, -3, z, "coarse_dirt");
    }
  }
}

/** On its belly, a wing left behind in the slide. */
function belly(ctx: BuildContext): void {
  const pose: Pose = { at: [0, 1, 1] };
  furrow(ctx, -7, 6, (z) => z * 0.2);
  body(ctx, pose, 4.5);
  wing(ctx, pose, 1, [1, 6.5]);
  wing(ctx, pose, -1, [1, 2.5]);
  wing(ctx, { at: [-4, 0, 1], yaw: 90 }, 1, [-0.5, 5.5]);
  porthole(ctx, [0, 1, 5], "z");
  // The open cockpit, and the hold behind it.
  ctx.fill({ x: 0, y: 1, z: 1, w: 1, h: 2, d: 3 }, ctx.AIR);
  ctx.set(0, 1, 2, "spruce_stairs[facing=north]");
  ctx.set(0, 1, 3, "lever[face=floor,facing=south]");
  ctx.set(0, 1, 1, "chest[facing=south,type=single]");
  ctx.set(0, 2, 1, "spruce_trapdoor[half=bottom,open=false,facing=south]");
  ctx.set(4, 0, 5, "campfire[lit=false]");
  ctx.set(6, 0, 5, "stripped_spruce_log[axis=z]");
  lantern(ctx, [6, 1, 5], false);
}

/** On its side, one wing straight up, and the other a roof for the camp. */
function cartwheel(ctx: BuildContext): void {
  const pose: Pose = { at: [-3, 1, 0], roll: 90 };
  body(ctx, pose, 4.5);
  wing(ctx, pose, 1, [1, 6.5]);
  // The torn wing, propped on poles for a lean-to.
  for (const z of [0, 4]) {
    ctx.fill({ x: 1, y: 0, z, w: 1, h: 3, d: 1 }, "spruce_fence");
    ctx.fill({ x: 5, y: 0, z, w: 1, h: 1, d: 1 }, "spruce_fence");
  }
  for (const [x, , z] of cellsIn([0, 0, -1, 5, 0, 5])) {
    const ragged = x === 5 && z > 2 && z !== 4;
    const stripe = x === 3 ? "waxed_weathered_cut_copper" : "smooth_quartz";
    const type = x % 2 === 0 ? "top" : "bottom"; // half a block down each time
    if (!ragged)
      ctx.set(x, Math.floor((7 - x) / 2), z, `${stripe}_slab[type=${type}]`);
  }
  porthole(ctx, [-3, 1, 5], "z");
  ctx.set(3, 0, 0, "chest[facing=south,type=single]");
  ctx.set(4, 0, 1, "hay_block[axis=z]");
  ctx.set(3, 0, 3, "brown_carpet");
  ctx.set(3, 0, 2, "brown_carpet");
  ctx.set(0, 0, 7, "campfire[lit=false]");
  ctx.set(2, 0, 7, "stripped_spruce_log[axis=x]");
  lantern(ctx, [2, 0, 1], false);
}

/** Soil under whatever touches the grass, loose things included. */
function ground(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-7, 0, -7, 7, 0, 7]))
    if (
      /lantern|carpet/u.test(ctx.get(x, 0, z)) &&
      ctx.get(x, -1, z) === ctx.KEEP
    )
      ctx.fill({ x, y: -3, z, w: 1, h: 3, d: 1 }, "coarse_dirt");
  footings(ctx, [-7, 0, -7, 7, 0, 7], "coarse_dirt");
}

const glider = ((ctx) => {
  variant(ctx, [crumpled, cartwheel, belly, perched])(ctx);
  ground(ctx);
  hideLights(ctx, [-7, -2, -7, 7, 8, 7]);
}) satisfies BuildProgram;

export default glider;
