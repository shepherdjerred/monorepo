/**
 * Clockwork Observatory. Great rings, crossed. y 12 .. 48.
 *
 * Origin: that of the base. Goes at the same place as the base.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { rings, SETS } from "./lib/rings.ts";

const build = ((ctx) => {
  rings(ctx, SETS.crossed);
}) satisfies BuildProgram;
export default build;
