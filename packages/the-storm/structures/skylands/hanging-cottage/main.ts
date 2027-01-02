/**
 * A cottage hung on chains over the void. Mount `edge`, box x and z -7 to 7,
 * y -17 to 7. The crane and its landing stand on the land (z < 0); a ladder on
 * a mast goes down to the house.
 *
 * Three homes by seed: a weaver's gabled cottage in a cradle, a gardener's
 * round bell hut, and a cloud boat on davits.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bellHut } from "./lib/bell.ts";
import { gabledCottage } from "./lib/gabled.ts";
import { gondola } from "./lib/gondola.ts";

const cottage = ((ctx) => {
  variant(ctx, [gabledCottage, bellHut, gondola])(ctx);
  hideLights(ctx, [-7, -19, -7, 7, 9, 7], (_x, y, z) => y < 0 && z < 0);
}) satisfies BuildProgram;

export default cottage;
