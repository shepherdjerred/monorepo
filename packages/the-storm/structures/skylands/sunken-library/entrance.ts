/**
 * Sunken Library, entrance. Mount `inside`, y -12 .. 15.
 *
 * Origin: the centre, at the surface. A stone book stands open in the sand with
 * its door at the front. A stair on the left goes down to a landing (feet
 * y -10) whose door, at x -2, z 11 .. 13, meets the first room's arrival.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { entrance } from "./lib/entrance.ts";

const build = ((ctx) => {
  entrance(ctx);
}) satisfies BuildProgram;
export default build;
