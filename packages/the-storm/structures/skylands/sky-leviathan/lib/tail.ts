/** The tail: the last joints of the spine, and its flukes standing on edge. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  hideLights,
  lantern,
  stand,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { skeleton, type Skeleton } from "./bone.ts";

/** The last joints sink into the ground, and the spine can be stepped onto. */
function joints(s: Skeleton): void {
  const { ctx, limb, fill, bones } = s;
  limb({ from: [0, 0, 0], to: [0, -0.6, 8], thick: [2.2, 1.9] });
  fill([-2, -2, -1, 2, 1, 2], bones.z, (x, y) => Math.abs(x) < 2 || y < 1);
  for (const z of [3, 7])
    fill(
      [-3, -1, z, 3, 2, z],
      "packed_mud",
      (x, y) => Math.hypot(x, y + 0.4) < 2.3,
    );
  // Ledges of bone worn into steps, half a block at a time, on both sides.
  for (const h of [-1, 1])
    for (let z = -1; z <= 1; z += 1) {
      fill(
        [-3, -2, z, 3, 1, z],
        "bone_block[axis=x]",
        (x, y) => x === 2 * h && y < 1,
      );
      ctx.set(2 * h, 1, z, "smooth_quartz_slab[type=bottom]");
      fill(
        [-3, -2, z, 3, 0, z],
        "bone_block[axis=x]",
        (x, y) => x === 3 * h && y < 1,
      );
      ctx.set(4 * h, -1, z, "bone_block[axis=x]");
      ctx.set(4 * h, 0, z, "smooth_quartz_slab[type=bottom]");
    }
}

/**
 * The flukes stand on edge across the end of the spine: a heavy bone along the
 * front of each, and shorter rays behind it up to the notch between them.
 */
function flukes(s: Skeleton): void {
  const { ctx, limb } = s;
  for (const h of [-1, 1])
    for (let k = 0; k < 5; k += 1) {
      const a = ((24 + k * 14) * Math.PI) / 180;
      const snapped = k > 0 && ctx.rng() < 0.25;
      const long = (16 - k * 2 + ctx.rng()) * (snapped ? 0.55 : 1);
      limb({
        from: [h * 0.8, 0, 7],
        to: [h * (1 + Math.cos(a) * long), Math.sin(a) * long, 8],
        thick: k === 0 ? [1.9, 0.7] : [1.1, 0.5],
        bend: [h * 0.8, k === 0 ? -1.6 : -0.6, 1.5],
      });
    }
}

/** Where the climbers set out from: a lamp post and what they left behind. */
function camp(s: Skeleton): void {
  const { ctx, mat } = s;
  const x = ctx.rng() < 0.5 ? 7 : -7;
  const inward = x > 0 ? -1 : 1;
  ctx.set(x, -1, 1, "cobblestone");
  for (let y = 0; y < 4; y += 1) ctx.set(x, y, 1, "spruce_fence");
  ctx.set(x, 4, 1, mat.axis("stripped_spruce_log", "x"));
  ctx.set(x + inward, 4, 1, mat.axis("stripped_spruce_log", "x"));
  lantern(ctx, [x + inward, 3, 1], true);
  ctx.set(x, 0, 2, "barrel");
  for (const z of [1, 2])
    for (const y of [-1, -2]) ctx.set(x, y, z, "cobblestone");
}

export function tail(ctx: BuildContext): void {
  const s = skeleton(ctx);
  s.carve([-4, 0, -2, 4, 5, 3]);
  flukes(s);
  joints(s);
  camp(s);
  hideLights(ctx, [-18, -1, -3, 18, 20, 12]);
  stand(ctx, [["start", 0, 2, 3]]);
}
