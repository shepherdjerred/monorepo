/**
 * A shrine to the wind. Mount `plot`, box x and z -7 to 7, y -4 to 13.
 *
 * Four shrines, dealt to seeds 1 to 4: a prayer mill with four sails, a gate hung
 * with bells, a round gate in a ring of banners, and a harp the wind plays.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { chimeGate } from "./lib/arch.ts";
import { prayerMill } from "./lib/mill.ts";
import { windHarp } from "./lib/harp.ts";
import { moonGate } from "./lib/moon.ts";

const shrine = ((ctx) => {
  variant(ctx, [prayerMill, chimeGate, moonGate, windHarp])(ctx);
  footings(ctx, [-7, 0, -7, 7, 0, 7], "stone_bricks", 4);
  hideLights(ctx, [-7, 0, -7, 7, 14, 7]);
}) satisfies BuildProgram;

export default shrine;
