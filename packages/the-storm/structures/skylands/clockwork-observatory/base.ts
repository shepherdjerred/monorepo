/**
 * Clockwork Observatory. Plinth, vault and gear hall. Mount `plot`, y -8 .. 14.
 *
 * Origin: the axis, first air above ground. Door at the front (+z). Vault at
 * (0, -5, -12), under copper shutters in the floor at y 5.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { base } from "./lib/base.ts";

const build = ((ctx) => {
  base(ctx);
}) satisfies BuildProgram;
export default build;
