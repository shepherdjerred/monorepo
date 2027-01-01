/**
 * Sky Leviathan, tail. `plot`: (0, 0, 0) is the first air above level ground
 * where the spine ends, and the front points inland. The spine joins it at
 * z 0 with its walking surface at y 2, and can be climbed from either side.
 * Box x -17 to 17, y -3 to 17, z -2 to 11.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { tail } from "./lib/tail.ts";

const part = ((ctx) => {
  tail(ctx);
}) satisfies BuildProgram;

export default part;
