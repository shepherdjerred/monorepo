/**
 * Sunken Library, right of the spine. Part of an `inside` mount, y -2 .. 13.
 *
 * The Last Page: the long hall with the open book and the vault.
 *
 * Origin: the axis of the library, at this room's own floor (feet y 0). You
 * arrive 8 higher, at x -1, z 11 .. 13, on a gallery.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { last } from "./lib/last.ts";

const build = ((ctx) => {
  last(ctx, { turned: false });
}) satisfies BuildProgram;
export default build;
