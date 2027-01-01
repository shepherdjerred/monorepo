/**
 * The wreck of a great skyship, older sister of the one at the Skyport. Mount
 * `plot`, box x and z -28 to 28, y -6 to 43.
 *
 * Four wrecks by seed: her back broken over a rock, nose down in the ground
 * like a tower, hung in the fallen frame of her own gas bag, and burnt out from
 * the bow. Each keeps the whole lines of the ship. Inside, level floors and
 * stairs lead through the hold to the captain's cabin, where the vault is.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { prune } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { burnt } from "./lib/burnt.ts";
import { hung } from "./lib/hung.ts";
import { squareBuried } from "./lib/planking.ts";
import { plunged } from "./lib/plunged.ts";
import { snapped } from "./lib/snapped.ts";
import { YARD } from "./lib/ship.ts";

const wreck = ((ctx) => {
  variant(ctx, [snapped, plunged, hung, burnt])(ctx);
  squareBuried(ctx);
  prune(ctx, YARD);
  footings(ctx, YARD, "coarse_dirt", 6);
  hideLights(ctx, YARD);
}) satisfies BuildProgram;

export default wreck;
