/**
 * Inverted Keep, one turn of the lined shaft. Mount `part`, 12 x 8 x 12:
 * x -4 .. 7, z -7 .. 4.
 *
 * Origin: the axis, at the lowest cell; it fills y 0 .. 7 and tiles every 8.
 * With the crown's origin at height U and the gate's at S, place n shafts at
 * U + 8, U + 16, ... where S = U + 16 + 8n. The crown may sit up to 7 deeper
 * in the rock to reach such a distance; it clears its own rooms.
 *
 * Every turn has a resting alcove at the back and a barred pocket in the rock
 * on the right. The seed picks their contents, so use different seeds for
 * turns that follow each other.
 *
 * Reserved: x -6 .. -5, z -1 .. 0 stays free beside the lining, through this
 * part and down to the crown's court, for a later lift or ladder. It would come
 * up in the gate's yard, left of the stair.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { shaftPart } from "./lib/shaft.ts";

const build = ((ctx) => {
  shaftPart(Math.floor(ctx.rng() * 3))(ctx);
}) satisfies BuildProgram;
export default build;
