/**
 * Clockwork Observatory. Middle storey: hourglass. y 15 .. 25.
 *
 * Origin: that of the base. Goes at the same place as the base.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { hourglass } from "./lib/hourglass.ts";
import { storey } from "./lib/storey.ts";

const build = ((ctx) => {
  storey(ctx, hourglass);
}) satisfies BuildProgram;
export default build;
