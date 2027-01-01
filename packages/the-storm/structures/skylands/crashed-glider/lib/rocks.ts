/** The two gliders that met a rock: one stopped at it, one landed on it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { body, hull, slopedWing, tail, wing } from "./craft.ts";

/** A rock that tapers up from `foot` across to `crown`, lumpy all the way. */
function crag(
  ctx: BuildContext,
  [cx, cz]: readonly [number, number],
  size: { foot: number; crown: number; height: number },
): void {
  const stone = ctx.mat.noise(
    [
      ["stone", 3],
      ["andesite", 2],
      ["cobblestone", 1],
    ],
    { scale: 2 },
  );
  const r = Math.ceil(size.foot + 1);
  for (const [x, y, z] of cellsIn([-r, 0, -r, r, size.height - 1, r])) {
    const reach = size.foot + ((size.crown - size.foot) * y) / size.height;
    const lump =
      (ctx.noise(x * 2 + y * 3, z * 2 - y, { scale: 2 }) - 0.5) * 1.4;
    if (Math.hypot(x, z) < reach + lump) ctx.set(cx + x, y, cz + z, stone);
  }
}

/** Stopped dead by a boulder. The tail went on without it. */
export function crumpled(ctx: BuildContext): void {
  crag(ctx, [-1, 5], { foot: 2, crown: 1, height: 3 });
  const pose: Pose = { at: [0, 1, 0] };
  hull(ctx, pose, [-3.5, 3.5]);
  porthole(ctx, [0, 1, 3], "front");
  // Sprung planks where the nose folded, and where the tail tore off.
  ctx.set(2, 0, 3, "spruce_stairs[facing=west]");
  ctx.set(1, 2, 3, "spruce_slab[type=bottom]");
  ctx.set(1, 1, -4, "dark_oak_slab[type=top]");
  ctx.set(0, 0, -4, "dark_oak_stairs[facing=south]");
  slopedWing(ctx, { x: -2, y: 1.5, z: -1 }, -1, 1.5);
  // The other wing lies where it fell, flat in the grass.
  wing(ctx, { at: [2, 0, 1] }, 1, [-0.5, 4.5]);
  tail(ctx, { at: [-2, 0, -6], yaw: 90 });
  hull(ctx, { at: [-2, 0, -6], yaw: 90 }, [-5.5, -3]);
  ctx.set(0, 1, 0, "chest[facing=south,type=single]");
  ctx.set(0, 2, 0, "spruce_trapdoor[half=bottom,open=false,facing=south]");
  ctx.set(0, 1, 1, "spruce_stairs[facing=north]");
  ctx.set(0, 2, 1, ctx.AIR);
  ctx.set(4, 0, 5, "campfire[lit=false]");
  ctx.set(6, 0, 5, "stripped_spruce_log[axis=z]");
  lantern(ctx, [6, 1, 5], false);
}

/** Whole, on top of a rock. The pilot built a ladder down, and walked home. */
export function perched(ctx: BuildContext): void {
  crag(ctx, [0, 0], { foot: 3, crown: 1.2, height: 4 });
  ctx.fill({ x: -1, y: 3, z: -1, w: 3, h: 1, d: 3 }, "stone");
  const pose: Pose = { at: [0, 5, 1] };
  body(ctx, pose, 4.5);
  slopedWing(ctx, { x: 2, y: 5, z: 0 }, 1, 2);
  slopedWing(ctx, { x: -2, y: 5, z: 0 }, -1, -2);
  porthole(ctx, [0, 5, 5], "front");
  ctx.fill({ x: 0, y: 5, z: 1, w: 1, h: 2, d: 3 }, ctx.AIR);
  ctx.set(0, 5, 1, "chest[facing=south,type=single]");
  ctx.set(0, 6, 1, "spruce_trapdoor[half=bottom,open=false,facing=south]");
  ctx.set(0, 5, 2, "spruce_stairs[facing=north]");
  ctx.set(0, 5, 3, "lever[face=floor,facing=south]");
  // The ladder stands on its own post, clear of the lumps in the rock.
  ctx.fill({ x: 2, y: 0, z: 3, w: 1, h: 5, d: 1 }, "stripped_spruce_log");
  ctx.fill({ x: 2, y: 0, z: 4, w: 1, h: 5, d: 1 }, "ladder[facing=south]");
  ctx.set(1, 4, 3, "spruce_planks");
  ctx.set(-4, 0, 4, "campfire[lit=false]");
  ctx.set(-4, 0, 6, "stripped_spruce_log[axis=x]");
  lantern(ctx, [-5, 0, 5], false);
}
