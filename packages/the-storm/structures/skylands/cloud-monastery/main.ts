/**
 * The cloud monastery: terraces stepping down a cliff edge, and a bell tower
 * that is seen from far out over the clouds. Mount `edge`, box x -23 to 23,
 * y -26 to 50, z -24 to 24.
 *
 * Two monasteries by seed: the tower standing out over the void with the
 * terraces round its foot, or the prayer hall thrown out over the void with the
 * tower behind it on the land. The way leads from the gate through the court,
 * the prayer hall and the scriptorium to the founder's cell, where the vault
 * is. Long stairs outside lead down past the cells to a terrace with a pool.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { lineRock } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { overTheLand, overTheVoid } from "./lib/plans.ts";

const monastery = ((ctx) => {
  variant(ctx, [overTheVoid, overTheLand])(ctx);
  lineRock(ctx, [-24, -25, -25, 24, -1, -5], "tuff_bricks");
  hideLights(ctx, [-25, -26, -25, 25, 50, 25], (_x, y, z) => y < 0 && z < 0);
}) satisfies BuildProgram;

export default monastery;
