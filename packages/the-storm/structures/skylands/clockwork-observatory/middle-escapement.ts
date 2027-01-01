/**
 * Clockwork Observatory. Middle storey: escapement. y 15 .. 25.
 *
 * Origin: that of the base. Goes at the same place as the base.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { escapement } from "./lib/escapement.ts";
import { storey } from "./lib/storey.ts";

const build = ((ctx) => {
  storey(ctx, escapement);
}) satisfies BuildProgram;
export default build;
