/**
 * A hut on stilts, for swamps and shallow water. Mount `plot`, box x and z -7 to
 * 7, y -6 to 14. The legs go down to y = -6; everything else keeps clear of the
 * ground, so the water under it may be up to five deep.
 *
 * Three huts, dealt to seeds 1 to 3: a thatched house with a porch and a boat, a
 * round hut on the roots of a dead mangrove, and two small cabins joined by a
 * bridge, one above the other.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { porchHut } from "./lib/porch.ts";
import { rootHut } from "./lib/root.ts";
import { twinHut } from "./lib/twin.ts";

const hut = ((ctx) => {
  variant(ctx, [porchHut, rootHut, twinHut])(ctx);
  hideLights(ctx, [-7, 1, -7, 7, 14, 7]);
}) satisfies BuildProgram;

export default hut;
