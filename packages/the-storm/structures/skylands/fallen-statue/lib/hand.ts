/** A hand that still holds up its lamp, and a foot a few steps away. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { carve, limb, overlay, PALE, PATINA, rubble } from "./stone.ts";

/** One arm still stands out of the ground, holding up the lamp. */
export function hand(ctx: BuildContext): void {
  const pose: Pose = { at: [1, 0, -2] };
  carve(ctx, pose, limb([0, -3, 0], [0, 5, 0], [2.6, 1.9]));
  overlay(ctx, pose, {
    inside: (u, v, w) => Math.abs(v - 2) < 1.5 && Math.hypot(u, w) < 3.1,
    kit: PATINA,
  });
  // The flat of the hand, then four fingers curling over, and the thumb.
  carve(ctx, pose, (u, v, w) => {
    const half = Math.min(3.5, 1.9 + (v - 4) * 0.8);
    return v > 4 && v < 9 && Math.abs(u) < half && w > -1.5 && w < 0.5;
  });
  for (const [i, u] of [-3, -1, 1, 3].entries()) {
    const top = [11, 12, 12, 11][i] ?? 11;
    const finger = { x: 1 + u, z: -2, w: 1, d: 1 };
    ctx.fill({ ...finger, y: 9, h: top - 8 }, PALE.full);
    ctx.set(1 + u, top + 1, -2, "polished_diorite_stairs[facing=south]");
    ctx.set(1 + u, top + 1, -1, "polished_diorite_slab[type=bottom]");
    ctx.set(1 + u, top, -1, "polished_diorite_stairs[facing=north,half=top]");
  }
  ctx.fill({ x: 5, y: 6, z: -2, w: 1, h: 2, d: 1 }, PALE.full);
  ctx.fill({ x: 6, y: 7, z: -2, w: 1, h: 3, d: 1 }, PALE.full);
  ctx.set(5, 5, -2, "polished_diorite_stairs[facing=west,half=top]");
  ctx.set(6, 6, -2, "polished_diorite_stairs[facing=west,half=top]");
  ctx.set(6, 10, -2, "polished_diorite_slab[type=bottom]");
  porthole(ctx, [1, 7, 0], "z", "pearlescent_froglight[axis=z]");
  ctx.fill({ x: 0, y: 5, z: -1, w: 3, h: 1, d: 2 }, PATINA.full);
  foot(ctx);
  ctx.set(6, 0, 4, "barrel[facing=up]");
  ctx.set(6, 1, 4, "diorite_slab[type=bottom]");
  rubble(ctx, [
    [7, 0, 4],
    [6, 0, 5],
    [-6, 0, -3],
    [5, 0, -6],
    [4, 0, 3],
    [-3, 0, -6],
    [7, 0, 0],
  ]);
}

/** A sandalled foot, snapped off above the ankle. */
function foot(ctx: BuildContext): void {
  const pose: Pose = { at: [-5, 0, 4], yaw: -12 };
  carve(ctx, pose, (u, v, w) => {
    const top = w < -1 ? 2 : 2 - (w + 1) * 0.3;
    return Math.abs(u) < 2 && w > -3.5 && w < 2.5 && v > -1 && v < top;
  });
  carve(ctx, pose, limb([0, 1, -2], [0, 4.4, -2.3], [1.7, 1.5]));
  for (const [i, u] of [-2, -1, 0, 1, 2].entries())
    ctx.set(
      -5 + u,
      0,
      7,
      i === 4 ? PALE.full : "polished_diorite_stairs[facing=north]",
    );
  overlay(ctx, pose, {
    inside: (u, v, w) =>
      Math.abs(w - 0.5) < 0.6 && Math.abs(u) < 2.5 && v > -1 && v < 2.1,
    kit: PATINA,
  });
}
