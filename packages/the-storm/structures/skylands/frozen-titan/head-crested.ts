/**
 * Frozen Titan. Head with a crest, y 31 .. 55. Goes at the same place as the trunk.
 *
 * Origin: the trunk's. The room in it opens into the neck at y 31.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { crested } from "./lib/heads.ts";

const build = ((ctx) => {
  crested(ctx);
}) satisfies BuildProgram;
export default build;
