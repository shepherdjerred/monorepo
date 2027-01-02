/** The head alone, sunk to the chin, with a shelter in its mouth. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { ball, carve, face, overlay, PATINA, rubble } from "./stone.ts";

/** Sunk to the chin and tilted. The open mouth is a way in. */
export function sunkenHead(ctx: BuildContext): void {
  const pose: Pose = { at: [0, 4, -2], roll: 10, pitch: -4 };
  const r = 6.2;
  face(ctx, pose, r);
  // The jaw is straight down to the ground, so no wind gets in.
  carve(
    ctx,
    { at: [0, 0, -2] },
    (u, v, w) => v > -1 && v < 4 && Math.hypot(u, w) < 5.9,
  );
  // Ears of the cap, as flaps.
  for (const side of [-1, 1])
    overlay(ctx, pose, {
      inside: ball([side * 6, 0, -0.5], [1.3, 3.2, 2]),
      kit: PATINA,
    });
  for (const [x, y, z] of cellsIn([-6, 0, -7, 6, 8, 3]))
    if (Math.hypot(x, (y - 1) * 0.95, z + 2) < 4.6) ctx.set(x, y, z, ctx.AIR);
  for (const [x, , z] of cellsIn([-5, 0, -7, 5, 0, 3]))
    if (Math.hypot(x, z + 2) < 5.2) ctx.set(x, -1, z, "polished_andesite");
  // The mouth: two high, three wide, with a lip over it.
  ctx.fill({ x: -1, y: 0, z: 2, w: 3, h: 2, d: 5 }, ctx.AIR);
  ctx.fill({ x: -1, y: -1, z: 2, w: 3, h: 1, d: 4 }, "polished_andesite");
  // Eyes.
  for (const [x, y] of [
    [-3, 5],
    [3, 6],
  ] as const) {
    ctx.fill(
      { x: x - 1, y: y - 1, z: 2, w: 3, h: 3, d: 3 },
      "polished_diorite",
    );
    ctx.set(x, y, 3, "pearlescent_froglight[axis=z]");
    porthole(ctx, [x, y, 4], "z", "light_blue_stained_glass");
  }
  ctx.fill({ x: -1, y: 5, z: 4, w: 3, h: 1, d: 1 }, "waxed_cut_copper");
  // A traveller slept here.
  ctx.set(-3, 0, -3, "spruce_slab[type=bottom]");
  ctx.set(-3, 0, -4, "hay_block[axis=z]");
  ctx.set(2, 0, -5, "chest[facing=south,type=single]");
  ctx.set(3, 0, -4, "stripped_spruce_log[axis=x]");
  ctx.set(0, 0, -2, "campfire[lit=false]");
  ctx.fill(
    { x: 0, y: 5, z: -2, w: 1, h: 2, d: 1 },
    "waxed_oxidized_copper_chain[axis=y]",
  );
  lantern(ctx, [0, 4, -2], true);
  rubble(ctx, [
    [5, 0, 6],
    [-5, 0, 6],
    [7, 0, 4],
    [-7, 0, 5],
    [-6, 0, 7],
  ]);
}
