/**
 * A market the sand has swallowed. Mount `inside`, box x and z -12 to 12,
 * y -16 to 8; the ground is at y = -1. Everything dug is faced with sandstone,
 * so loose sand around it has nothing to fall into.
 *
 * Three markets, dealt to seeds 1 to 3: a domed weighing hall over a cistern, a
 * vaulted street with a warehouse and a tea room, and a stepwell ringed by stalls.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { lineRock } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { domedHall } from "./lib/hall.ts";
import { rock } from "./lib/stone.ts";
import { stepwell } from "./lib/well.ts";
import { street } from "./lib/street.ts";

const bazaar = ((ctx) => {
  variant(ctx, [domedHall, street, stepwell])(ctx);
  lineRock(ctx, [-13, -16, -13, 13, -1, 13], rock(ctx));
  hideLights(ctx, [-13, -16, -13, 13, 7, 13]);
}) satisfies BuildProgram;

export default bazaar;
