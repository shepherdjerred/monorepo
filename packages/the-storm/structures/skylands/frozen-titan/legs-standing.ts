/**
 * Frozen Titan. Legs, standing. Mount `plot`, y -4 .. 29; the hips are at y 30.
 *
 * Origin: the axis of the titan, on the ground. Always with the trunk at y 30.
 * You enter the left boot at x -12 .. -10, z 17 .. 21 and climb two stairs round
 * a bone. They end in the belly at x -6 .. -5, z 4 .. 5. The rail round that
 * hole is part of the legs, which own x -8 .. -4, y 30, z -1 .. 6.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { standing } from "./lib/legs.ts";

const build = ((ctx) => {
  standing(ctx);
}) satisfies BuildProgram;
export default build;
