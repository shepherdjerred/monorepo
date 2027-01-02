/**
 * A windmill and its farm. Mount `plot`, box x and z -14 to 14, y -5 to 29.
 *
 * Three mills, dealt to seeds 1 to 3: a tall stone tower with a green cap, a
 * wooden house that turns on one post, and a squat white tower with eight
 * three-cornered sails. All can be entered and climbed.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { clothMill } from "./lib/cloth.ts";
import { postMill } from "./lib/post.ts";
import { towerMill } from "./lib/tower.ts";

const farm = ((ctx) => {
  variant(ctx, [towerMill, postMill, clothMill])(ctx);
  footings(ctx, [-14, 0, -14, 14, 0, 14], "cobblestone", 4);
  hideLights(ctx, [-14, 0, -14, 14, 30, 14]);
}) satisfies BuildProgram;

export default farm;
