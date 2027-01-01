import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  cutCopper,
  footings,
  gable,
  hideLights,
  lantern,
  mastLadder,
  platform,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

/** A porthole under a gable, a raking beam with a lantern, and a railed deck. */
const build = ((ctx) => {
  ctx.fill({ x: 0, y: 0, z: 0, w: 7, h: 6, d: 1 }, "stone_bricks");
  porthole(ctx, [3, 3, 0], "front");
  gable(
    ctx,
    { x: 0, z: -5, w: 7, d: 6, y: 6 },
    { ridge: "z", kit: cutCopper("waxed_oxidized"), infill: "calcite" },
  );
  for (const x of [0, 6])
    ctx.fill({ x, y: 0, z: -5, w: 1, h: 6, d: 1 }, "stripped_spruce_log");
  platform(
    ctx,
    { x: 15, y: 4, z: -2, w: 5, d: 5 },
    { deck: "spruce_planks", rail: "spruce_fence", open: () => false },
  );
  mastLadder(ctx, { x: 17, z: 1, top: 4, bottom: 0 }, "stripped_spruce_log");
  beam(ctx, [6, 0, 1], [10, 7, 1], "dark_oak_log");
  beam(ctx, [11, 7, 1], [13, 7, 1], "dark_oak_log");
  beam(ctx, [13, 6, 1], [13, 4, 1], "waxed_copper_chain");
  lantern(ctx, [13, 3, 1], true);
  footings(ctx, [0, 0, -5, 19, 0, 2], "cobblestone");
  hideLights(ctx, [-1, 0, -6, 19, 12, 2]);
}) satisfies BuildProgram;

export default build;
