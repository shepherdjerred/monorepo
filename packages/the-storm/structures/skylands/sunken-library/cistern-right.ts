/**
 * Sunken Library, right of the spine. Part of an `inside` mount, y -2 .. 13.
 *
 * The Drowned Archive: a causeway round a bowl, over dark water.
 *
 * Origin: the axis of the library, at this room's own floor (feet y 0). You
 * arrive 8 higher, at x -1, z 11 .. 13, on a gallery. You leave at floor
 * level through the same wall at z -13 .. -11.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cistern } from "./lib/cistern.ts";

const build = ((ctx) => {
  cistern(ctx, { turned: false });
}) satisfies BuildProgram;
export default build;
