/**
 * Frozen Titan. Left arm (x < 0) with a greatsword. Solid.
 *
 * Origin: the trunk's. Goes at the same place as the trunk.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { sword } from "./lib/arms.ts";

const build = ((ctx) => {
  sword(ctx);
}) satisfies BuildProgram;
export default build;
