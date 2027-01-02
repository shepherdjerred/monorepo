/**
 * A caravan the winter caught. Mount `plot`, box x and z -10 to 10, y -3 to 8.
 *
 * Three caravans, dealt to seeds 1 to 3: wagons drawn up in a ring round a dead
 * fire, a great ice sled with its sail still set, and a walking house on runners
 * that a wave of ice broke over.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { prune } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { snowHouse } from "./lib/house.ts";
import { iceSled } from "./lib/sled.ts";
import { wagonRing } from "./lib/wagons.ts";

const caravan = ((ctx) => {
  variant(ctx, [wagonRing, iceSled, snowHouse])(ctx);
  prune(ctx, [-10, 0, -10, 10, 8, 10]);
  footings(ctx, [-10, 0, -10, 10, 0, 10], "packed_ice", 3);
  hideLights(ctx, [-10, 0, -10, 10, 7, 10]);
}) satisfies BuildProgram;

export default caravan;
