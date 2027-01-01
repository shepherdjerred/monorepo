/**
 * A pier for fishing the clouds. Mount `edge`, box x and z -6 to 6, y -10 to 8:
 * the land is behind (z < 0), and the deck stands out over the drop.
 *
 * Three piers by seed: a straight one with a shack, a lift net on a leaning
 * frame, and a broken cross-head with a skiff slung under it.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { brokenPier } from "./lib/broken.ts";
import { liftNet } from "./lib/lift-net.ts";
import { straightPier } from "./lib/straight.ts";

const pier = ((ctx) => {
  variant(ctx, [straightPier, liftNet, brokenPier])(ctx);
  hideLights(ctx, [-6, -10, -6, 6, 9, 6], (_x, y, z) => y < 0 && z < 0);
}) satisfies BuildProgram;

export default pier;
