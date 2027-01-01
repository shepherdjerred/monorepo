/**
 * A sail-weaver's cottage in a cradle of four chains. The way in is down the
 * mast, through the roof. Her savings are under a board in the floor.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  cutCopper,
  gable,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { booms, CHAIN, landing, POST } from "./derrick.ts";

const FLOOR = -13;

function cradle(ctx: BuildContext): void {
  for (const x of [-5, 5]) {
    beam(ctx, [x, FLOOR - 1, 0], [x, FLOOR - 1, 7], "stripped_dark_oak_log");
    for (const z of [1, 6])
      for (let y = 4; y >= FLOOR; y -= 1)
        ctx.set(x, y, z, ctx.mat.axis(CHAIN, "y"));
  }
  for (const z of [1, 6])
    beam(ctx, [-6, FLOOR - 1, z], [6, FLOOR - 1, z], "stripped_dark_oak_log");
}

function shell(ctx: BuildContext): void {
  const at = { x: -3, z: 1, w: 7, d: 6 };
  ctx.fill({ ...at, y: FLOOR, h: 1 }, "spruce_planks");
  ctx.fill({ ...at, y: FLOOR + 1, h: 4 }, "calcite");
  ctx.fill({ ...at, y: FLOOR + 1, h: 1 }, "spruce_planks");
  ctx.fill({ x: -2, y: FLOOR + 1, z: 2, w: 5, h: 4, d: 4 }, ctx.AIR);
  for (const x of [-3, 3])
    for (const z of [1, 6])
      ctx.fill({ x, y: FLOOR + 1, z, w: 1, h: 4, d: 1 }, POST);
  gable(
    ctx,
    { ...at, y: FLOOR + 5 },
    { ridge: "z", kit: cutCopper("waxed_oxidized"), infill: "spruce_planks" },
  );
  porthole(ctx, [0, FLOOR + 3, 6], "front");
  for (const x of [-3, 3]) {
    ctx.fill({ x, y: FLOOR + 2, z: 3, w: 1, h: 2, d: 2 }, "glass_pane");
    const facing = x < 0 ? "east" : "west";
    for (const z of [3, 4])
      ctx.set(
        x < 0 ? -4 : 4,
        FLOOR + 1,
        z,
        `dark_oak_stairs[facing=${facing},half=top]`,
      );
  }
  // A ballast keel under the floor, and a glass board to look down through.
  ctx.fill({ x: -1, y: FLOOR - 1, z: 2, w: 3, h: 1, d: 4 }, "dark_oak_planks");
  ctx.fill(
    { x: 0, y: FLOOR - 2, z: 2, w: 1, h: 1, d: 4 },
    "stripped_dark_oak_log[axis=z]",
  );
}

function weaver(ctx: BuildContext): void {
  const y = FLOOR + 1;
  ctx.set(2, y, 2, "loom[facing=south]");
  ctx.set(2, y, 3, "white_wool");
  ctx.set(2, y + 1, 3, "orange_carpet");
  ctx.set(-2, y, 5, "orange_bed[facing=north,part=foot]");
  ctx.set(-2, y, 4, "orange_bed[facing=north,part=head]");
  ctx.set(-2, y, 2, "smoker[facing=east,lit=false]");
  ctx.set(2, y, 5, "spruce_stairs[facing=east]");
  ctx.set(1, FLOOR, 5, "barrel[facing=up]");
  ctx.set(1, FLOOR + 1, 5, "brown_carpet");
  ctx.set(0, y, 5, "brown_carpet");
  ctx.set(0, y, 4, "brown_carpet");
  ctx.set(1, y, 4, "brown_carpet");
  beam(ctx, [-3, FLOOR + 5, 5], [3, FLOOR + 5, 5], POST);
  lantern(ctx, [1, FLOOR + 4, 5], true);
}

export function gabledCottage(ctx: BuildContext): void {
  booms(ctx, 5, 5);
  cradle(ctx);
  shell(ctx);
  weaver(ctx);
  landing(ctx, { x: 0, z: 3, bottom: FLOOR + 1 });
  // The ridge is open in front of the ladder. The deck above keeps it dry.
  ctx.fill({ x: 0, y: FLOOR + 8, z: 4, w: 1, h: 2, d: 1 }, ctx.AIR);
}
