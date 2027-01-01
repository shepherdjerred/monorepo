/**
 * Frozen Titan. Legs, standing. Mount `plot`, y -4 .. 29; the hips are at y 30.
 *
 * Origin: the axis of the titan, on the ground. Always with the trunk at y 30.
 * You enter the left boot at x -12 .. -10, z 17 .. 21 and climb to the belly
 * through a hatch at (-7, 29, 5).
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { standing } from "./lib/legs.ts";

const build = ((ctx) => {
  standing(ctx);
}) satisfies BuildProgram;
export default build;
