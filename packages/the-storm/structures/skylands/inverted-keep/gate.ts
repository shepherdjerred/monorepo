/**
 * Inverted Keep, surface gatehouse. Mount `plot`, 21 x 19, y -8 .. 18.
 *
 * The road side is the front (+z). The shaft opening is the central 5x5
 * (x and z -2 .. 2) with its step at the front (x -1 .. 0, z 3, feet y 0).
 * The gate already contains the first turn of the stair (y -8 .. -1), so the
 * top shaft goes 16 below it. See shaft.ts for the spacing rule.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { gate } from "./lib/gate.ts";

const build = ((ctx) => {
  gate(ctx);
}) satisfies BuildProgram;
export default build;
