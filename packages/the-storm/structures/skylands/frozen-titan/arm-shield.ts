/**
 * Frozen Titan. Right arm (x > 0) with a long shield. Solid.
 *
 * Origin: the trunk's. Goes at the same place as the trunk.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { shield } from "./lib/arms.ts";

const build = ((ctx) => {
  shield(ctx);
}) satisfies BuildProgram;
export default build;
