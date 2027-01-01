/**
 * Inverted Keep, last tier: vault room over the void. 25 wide, 29 deep with
 * its balcony, down to y -55.
 *
 * Origin: the axis, at the join plane, as in hall.ts. Nothing goes below it.
 * Every opening is glazed. The balcony at the back (-z, feet y -16) is shut by
 * nine iron bars at x -1 .. 1, y -16 .. -14, z -11; a fight that ends here can
 * remove them to open the way out.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { tip } from "./lib/tip.ts";

const build = ((ctx) => {
  tip(ctx);
}) satisfies BuildProgram;
export default build;
