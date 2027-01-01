/**
 * Frozen Titan. Trunk: belly, spine, shoulder, chest with the vault, neck. y 0 .. 35.
 *
 * Origin: the axis, at the belly floor. Goes at the height of the hips: y 30 on
 * the standing legs, y 17 on the kneeling ones. Vault at (0, 12, 7).
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { torso } from "./lib/torso.ts";

const build = ((ctx) => {
  torso(ctx);
}) satisfies BuildProgram;
export default build;
