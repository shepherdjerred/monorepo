/**
 * Storm Spire, foot. Mount `plot`, 41 x 43, y -8 .. 33.
 *
 * Origin: the axis of the spire, on the ground. The door faces the front and
 * the hall floor is ground level (feet y 0). The foot fills y -8 .. 22; the
 * first storey goes at y 24 and writes the floor at y 23.
 * Rooms: the struck hall (feet 0), then up a buried ramp on the left to the
 * grounding room (feet 8). The copper tube leaves it at the back and ends, on
 * the right, at the front porch of the next storey (feet y 24).
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { base } from "./lib/base.ts";

const build = ((ctx) => {
  base(ctx);
}) satisfies BuildProgram;
export default build;
