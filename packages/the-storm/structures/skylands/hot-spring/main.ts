/**
 * Hot pools in cold rock. Mount `inside`, box x and z -9 to 9, y -7 to 7; the
 * ground is at y = -1. Every pool has a written bed and written sides, so none
 * can leak.
 *
 * Three springs, dealt to seeds 1 to 3: terraces down the side of a mineral
 * mound, a crater with a pavilion on its island, and a roofed bath house with a
 * cave pool behind it. Steam comes from fires sunk in the vents beside the water.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { lineRock } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bathHouse } from "./lib/bath.ts";
import { crater } from "./lib/crater.ts";
import { terraces } from "./lib/terraces.ts";
import { cap, crust } from "./lib/water.ts";

const spring = ((ctx) => {
  variant(ctx, [terraces, crater, bathHouse])(ctx);
  lineRock(ctx, [-9, -7, -9, 9, -1, 9], crust(ctx));
  cap(ctx, [-9, -7, -9, 9, 7, 9]);
  hideLights(ctx, [-9, -7, -9, 9, 7, 9]);
}) satisfies BuildProgram;

export default spring;
