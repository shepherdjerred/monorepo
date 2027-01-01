/**
 * Storm Spire, middle storey. Mount `plot`, y -2 .. 20, within 20 of the axis.
 *
 * Leyden gallery: two jars, a flight to a gallery and a bridge between them.
 *
 * Origin: the axis, at walking height (feet y 0, floor at y -1, ceiling y 14).
 * Storeys stand 16 apart, in any order. You enter by the front porch and leave
 * by the back door from the bridge, feet y 8. The tube then climbs round the
 * left to the front porch of the next storey (feet y 16).
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { jars } from "./lib/jars.ts";

const build = ((ctx) => {
  jars(ctx);
}) satisfies BuildProgram;
export default build;
