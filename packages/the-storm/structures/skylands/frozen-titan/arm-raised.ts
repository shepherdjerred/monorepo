/**
 * Frozen Titan. Right arm (x > 0), raised with an open hand. Solid.
 *
 * Origin: the trunk's. Goes at the same place as the trunk.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { raised } from "./lib/arms.ts";

const build = ((ctx) => {
  raised(ctx);
}) satisfies BuildProgram;
export default build;
