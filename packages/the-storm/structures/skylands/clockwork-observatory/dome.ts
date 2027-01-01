/**
 * Clockwork Observatory. Dome, telescope and ring platform. y 20 .. 43.
 *
 * Origin: that of the base. Goes at the same place as the base.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { dome } from "./lib/dome.ts";

const build = ((ctx) => {
  dome(ctx);
}) satisfies BuildProgram;
export default build;
