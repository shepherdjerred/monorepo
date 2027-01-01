/**
 * Inverted Keep, one turn of the lined shaft. Mount `part`, 9 x 8 x 9.
 *
 * Origin: the axis, at the lowest cell; it fills y 0 .. 7 and tiles every 8.
 * With the crown's origin at height U and the gate's at S, place n shafts at
 * U + 8, U + 16, ... where S = U + 16 + 8n. The crown may sit up to 7 deeper
 * in the rock to reach such a distance; it clears its own rooms.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { shaft } from "./lib/shaft.ts";

const build = ((ctx) => {
  shaft(ctx);
}) satisfies BuildProgram;
export default build;
