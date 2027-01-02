import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { fitSolid } from "@shepherdjerred/mc-build/components/solids/index.ts";

/** A dome, a curved roof and a slanted beam on a grass pad. */
const build = ((ctx) => {
  ctx.fill({ x: 0, y: 0, z: 0, w: 46, h: 1, d: 18 }, "grass_block");
  fitSolid(ctx, {
    bounds: [1, 1, 2, 14, 7, 15],
    inside: (x, y, z) => Math.hypot(x - 8, y - 1, z - 9) < 6.5,
    kit: {
      full: "stone_bricks",
      stairs: "stone_brick_stairs",
      slab: "stone_brick_slab",
    },
  });
  fitSolid(ctx, {
    bounds: [17, 1, 2, 30, 9, 15],
    inside: (x, y) => y - 1 < 8 * (1 - (Math.abs(x - 24) / 7) ** 1.6),
    kit: {
      full: "spruce_planks",
      stairs: "spruce_stairs",
      slab: "spruce_slab",
    },
  });
  fitSolid(ctx, {
    bounds: [33, 1, 7, 45, 9, 10],
    inside: (x, y) => Math.abs(y - 1 - (x - 33) * 0.6) < 1.2,
    kit: {
      full: "deepslate_bricks",
      stairs: "deepslate_brick_stairs",
      slab: "deepslate_brick_slab",
    },
  });
}) satisfies BuildProgram;

export default build;
