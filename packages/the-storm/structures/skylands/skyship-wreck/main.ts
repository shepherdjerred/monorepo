/**
 * The wreck of a skyship, sister of the one at the Skyport. Mount `plot`, box
 * x and z -20 to 20, y -6 to 31.
 *
 * Four wrecks by seed: broken in two with the hold open, standing on her nose
 * as a tower, keel up with the gas bag fallen over her, and on her side with
 * the bag alongside. In each the way
 * leads through the hold to the captain's cabin, where the vault is.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { broken } from "./lib/broken.ts";
import { capsized } from "./lib/capsized.ts";
import { onNose } from "./lib/nose.ts";
import { onSide } from "./lib/side.ts";
import { YARD } from "./lib/ship.ts";

const wreck = ((ctx) => {
  variant(ctx, [broken, onNose, capsized, onSide])(ctx);
  footings(ctx, YARD, "coarse_dirt", 6);
  hideLights(ctx, YARD);
}) satisfies BuildProgram;

export default wreck;
