/**
 * A colossus of the first Skywright, long fallen. Mount `plot`, box x and z -9
 * to 9, y -4 to 13. Its goggles are the Skywrights' copper portholes.
 *
 * Four ruins, dealt to seeds 1 to 4: lying in pieces round its plinth, a hand that
 * still holds up a lamp, a head sunk to the chin with a shelter in its mouth, and
 * a pair of legs that still stand.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { hand } from "./lib/hand.ts";
import { sunkenHead } from "./lib/head.ts";
import { standingLegs } from "./lib/legs.ts";
import { toppled } from "./lib/pieces.ts";

const statue = ((ctx) => {
  variant(ctx, [toppled, hand, sunkenHead, standingLegs])(ctx);
  footings(ctx, [-9, 0, -9, 9, 0, 9], "stone_bricks", 4);
  hideLights(ctx, [-9, 0, -9, 9, 14, 9]);
}) satisfies BuildProgram;

export default statue;
