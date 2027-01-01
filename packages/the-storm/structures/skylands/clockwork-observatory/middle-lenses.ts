/**
 * Clockwork Observatory. Middle storey: lenses. y 15 .. 25.
 *
 * Origin: that of the base. Goes at the same place as the base.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { lenses } from "./lib/lenses.ts";
import { storey } from "./lib/storey.ts";

const build = ((ctx) => {
  storey(ctx, lenses);
}) satisfies BuildProgram;
export default build;
