/**
 * Storm Spire, top. Mount `plot`, 33 x 33, y -2 .. 27.
 *
 * Origin: the axis, at walking height. Goes 16 above the last storey, so at
 * y 24 + 16 * storeys. Rooms: the last rest (feet 0), then a stair at the back
 * up into the globe (feet 6) with the vault across the floor at (0, 8, 10).
 * The crown is closed. Its eye, the white disc of radius 3 at y 21, is the
 * part that the last fight removes: fly out, never in.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { summit } from "./lib/summit.ts";

const build = ((ctx) => {
  summit(ctx);
}) satisfies BuildProgram;
export default build;
