/**
 * Inverted Keep, feasting hall. Middle floor: 29 wide, 16 per storey.
 *
 * Origin: the axis, at the join plane (the walking level of the floor above).
 * Fills y -17 .. -2, plus the stair in the central 5x5 at y -1. Battlements
 * hang to y -21, a balcony reaches z 16. The next part goes at y -16.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { hall } from "./lib/hall.ts";

const build = ((ctx) => {
  hall(ctx);
}) satisfies BuildProgram;
export default build;
