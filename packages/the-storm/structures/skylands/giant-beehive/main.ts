/**
 * A beehive bigger than a house. Mount `plot`, box x and z -9 to 9, y -4 to 23.
 *
 * Three hives, dealt to seeds 1 to 3: a straw skep grown into a great tree, a
 * keeper's stack of boxes on legs, and a comb of six-sided towers. The nests
 * inside are full of honey; the bees have to be added by the generator.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { boxHive } from "./lib/boxes.ts";
import { combHive } from "./lib/comb.ts";
import { treeHive } from "./lib/tree.ts";

const beehive = ((ctx) => {
  variant(ctx, [treeHive, boxHive, combHive])(ctx);
  footings(ctx, [-9, 0, -9, 9, 0, 9], "stone_bricks", 4);
  hideLights(ctx, [-9, 0, -9, 9, 23, 9]);
}) satisfies BuildProgram;

export default beehive;
