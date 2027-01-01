/** In pieces round its plinth: one leg up, one down, the bust and the head. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  lantern,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  ball,
  carve,
  face,
  limb,
  overlay,
  PALE,
  PATINA,
  rubble,
} from "./stone.ts";

/** The plinth, with the one leg that did not fall. */
function plinth(ctx: BuildContext): void {
  ctx.fill({ x: -9, y: 0, z: -9, w: 7, h: 1, d: 6 }, "stone_bricks");
  ctx.fill({ x: -8, y: 1, z: -8, w: 5, h: 1, d: 4 }, "polished_andesite");
  ctx.fill({ x: -6, y: 1, z: -5, w: 1, h: 1, d: 1 }, "chiseled_stone_bricks");
  const leg: Pose = { at: [-7, 2, -7] };
  carve(ctx, leg, limb([0, 0, 0], [0, 4.6, 0], [1.2, 1.35]));
  carve(
    ctx,
    leg,
    (u, v, w) => Math.abs(u) < 1.5 && v < 0.9 && w > 0 && w < 2.5,
  );
  // Of the other there is only the sole.
  ctx.fill(
    { x: -5, y: 2, z: -7, w: 2, h: 1, d: 2 },
    "polished_diorite_slab[type=bottom]",
  );
}

/** The other leg, bent at the knee, its sandal towards the path. */
function fallenLeg(ctx: BuildContext): void {
  const leg: Pose = { at: [-6, 1, 2] };
  carve(ctx, leg, limb([0.8, 0, -2.6], [0, 0.9, 1.2], [1.5, 1.25]));
  carve(ctx, leg, limb([0, 0.9, 1.2], [-0.6, 0, 5], [1.25, 0.95]));
  carve(
    ctx,
    leg,
    (u, v, w) =>
      Math.abs(u + 0.6) < 1.1 && v > -1 && v < 2.5 && w > 4.5 && w < 6.5,
  );
  overlay(ctx, leg, {
    inside: (u, v, w) =>
      Math.abs(w - 3) < 0.5 && Math.hypot(u + 0.2, v - 0.5) < 1.6,
    kit: PATINA,
  });
}

/** The bust, upright, sunk to the ribs: shoulders, neck and one arm. */
function bust(ctx: BuildContext): void {
  const body: Pose = { at: [4, 0, -5] };
  carve(ctx, body, (u, v, w) => {
    const half = 1.9 + Math.max(0, v) * 0.26;
    return v < 4.5 && Math.abs(u) < half && Math.abs(w) < 1.5;
  });
  for (const side of [-1, 1])
    carve(ctx, body, ball([side * 3.1, 3.4, 0], [1.6, 1.5, 1.6]));
  carve(ctx, body, limb([0, 4, 0], [0, 6, 0], [1.2, 1.1]));
  // One arm hangs at its side, clear of the ribs. The other is a stump.
  ctx.fill({ x: 8, y: 0, z: -6, w: 1, h: 3, d: 2 }, PALE.full);
  // A sash from the shoulder, and the break across the neck.
  overlay(ctx, body, {
    inside: (u, v, w) =>
      Math.abs(u - v * 0.9 + 1.8) < 0.75 &&
      Math.abs(v - 2) < 2.5 &&
      w > 0.5 &&
      w < 1.9,
    kit: PATINA,
  });
  ctx.set(4, 6, -6, PALE.slab ?? PALE.full);
}

/** The head on its ear, looking at whoever comes up the path. */
function fallenHead(ctx: BuildContext): void {
  const head: Pose = { at: [4, 3, 4], roll: 90 };
  face(ctx, head, 3.4);
  for (const y of [1, 5])
    porthole(ctx, [3, y, 7], "front", "light_blue_stained_glass");
}

export function toppled(ctx: BuildContext): void {
  plinth(ctx);
  fallenLeg(ctx);
  bust(ctx);
  fallenHead(ctx);
  // Someone hid a barrel behind the bust, where the neck would have fallen.
  ctx.set(2, 0, -8, "barrel[facing=north]");
  ctx.set(2, 1, -8, "diorite_slab[type=bottom]");
  lantern(ctx, [-3, 1, -4], false);
  rubble(ctx, [
    [3, 0, -8],
    [0, 0, -3],
    [-1, 0, 6],
    [0, 0, 1],
    [8, 0, -1],
    [-3, 0, 6],
  ]);
}
