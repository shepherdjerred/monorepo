/**
 * An old mine with ore still in its walls. Mount `inside`, box x and z -10 to
 * 10, y -24 to 9; the ground is at y = -1 and everything below is cut from rock.
 *
 * Three mines by seed: a winding tower over a shaft with two levels, a quarry in
 * steps with a crane, and a house over an incline down to a cavern.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { inclineMine } from "./lib/incline.ts";
import { quarry } from "./lib/quarry.ts";
import { shaftMine } from "./lib/shaft.ts";

const diggings = ((ctx) => {
  variant(ctx, [shaftMine, inclineMine, quarry])(ctx);
  hideLights(ctx, [-10, -24, -10, 10, 10, 10]);
}) satisfies BuildProgram;

export default diggings;
