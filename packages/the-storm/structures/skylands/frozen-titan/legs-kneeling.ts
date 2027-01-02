/**
 * Frozen Titan. Legs, kneeling. Mount `plot`, y -4 .. 24; the hips are at y 17.
 *
 * Origin: the axis of the titan, on the ground. Always with the trunk at y 17.
 * You enter the left boot at x -12 .. -10, z 22 .. 26, climb the shin, walk
 * back along the thigh and come up in the belly at x -8 .. -6, z 0 .. 3.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { kneeling } from "./lib/legs.ts";

const build = ((ctx) => {
  kneeling(ctx);
}) satisfies BuildProgram;
export default build;
