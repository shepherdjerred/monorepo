/**
 * Frozen Titan. Left arm (x < 0) with a halberd. Solid.
 *
 * Origin: the trunk's. Goes at the same place as the trunk.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { halberd } from "./lib/arms.ts";

const build = ((ctx) => {
  halberd(ctx);
}) satisfies BuildProgram;
export default build;
