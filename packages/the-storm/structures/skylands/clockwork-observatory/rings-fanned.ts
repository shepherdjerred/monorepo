/**
 * Clockwork Observatory. Great rings, fanned. y 12 .. 48.
 *
 * Origin: that of the base. Goes at the same place as the base.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { rings, SETS } from "./lib/rings.ts";

const build = ((ctx) => {
  rings(ctx, SETS.fanned);
}) satisfies BuildProgram;
export default build;
