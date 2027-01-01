/**
 * Inverted Keep, top tier. Mount `under`, 53 x 55.
 *
 * Origin: the axis, at the first cell below the land. The court fills
 * y -17 .. -1, towers hang to about y -60, ragged masonry grips the rock up to
 * y 10, and the stair continues up through y 7. The next part goes at y -16.
 * The stair from above ends at a gallery (feet y -8); the grand flight leads to
 * the back, and the stair down starts at the front of the floor. The warders'
 * stair joins the two for the way back, as described in hall.ts.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { crown } from "./lib/crown.ts";

const build = ((ctx) => {
  crown(ctx);
}) satisfies BuildProgram;
export default build;
