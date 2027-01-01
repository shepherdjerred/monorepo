/**
 * Sky Leviathan, skull. `plot`: (0, 0, 0) is the first air above level ground
 * under the brain case, and the front is the snout, pointing inland. The spine
 * joins it at z -11 with its walking surface at y 6.
 * Box x -13 to 13, y -4 to 24, z -14 to 17.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { skull } from "./lib/skull.ts";

const part = ((ctx) => {
  skull(ctx);
}) satisfies BuildProgram;

export default part;
