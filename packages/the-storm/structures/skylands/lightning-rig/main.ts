/**
 * A rig that catches lightning, for the Stormfront. Mount `plot`, box x and z
 * -7 to 7, y -4 to 23. Nothing in it burns, and all its copper is waxed.
 *
 * Three rigs by seed: a lattice pylon to climb, a coil over its keeper's den,
 * and a tripod with a great hoop that was never finished.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { stormCoil } from "./lib/coil.ts";
import { masonry } from "./lib/parts.ts";
import { pylon } from "./lib/pylon.ts";
import { tripod } from "./lib/tripod.ts";

const rig = ((ctx) => {
  variant(ctx, [pylon, stormCoil, tripod])(ctx);
  footings(ctx, [-7, 0, -7, 7, 0, 7], masonry(ctx), 4);
  hideLights(ctx, [-7, 0, -7, 7, 23, 7]);
}) satisfies BuildProgram;

export default rig;
