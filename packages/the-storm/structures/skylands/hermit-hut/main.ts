/**
 * A recluse's hut. Mount `plot`, footprint within 13x13, front at +z.
 *
 * Three massings by seed: 0 a crooked tower house, 1 a wrecked skiff turned
 * keel-up on a stone footing, 2 a turf burrow with a tree on its back.
 * Seeds 1, 2 and 3 give 2, 0 and 1; seeds 4, 5 and 6 give 0, 1 and 2.
 */
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { boat } from "./lib/boat.ts";
import { burrow } from "./lib/burrow.ts";
import { tower } from "./lib/tower.ts";

const hut = ((ctx) => {
  // The eighth draw is the first that separates seeds 1 to 3.
  let draw = 0;
  for (let i = 0; i < 8; i += 1) draw = ctx.rng();
  const build = [tower, boat, burrow][Math.floor(draw * 3)] ?? tower;
  build(ctx);
  // Terrain may rise a little around the plot: keep yard and rooms clear.
  for (const [x, y, z] of cellsIn([-6, 0, -6, 6, 5, 6]))
    if (Math.hypot(x, z) < 7.6 && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, ctx.AIR);
}) satisfies BuildProgram;

export default hut;
