/** A house on runners with a stove in it, and the wave of ice that stopped it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  door,
  room,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  cutCopper,
  gable,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { DARK, deadFire, drift, POST, tent, WOOD } from "./ice.ts";

function house(ctx: BuildContext): void {
  const at = { x: -4, z: -4, w: 7, d: 8 };
  for (const x of [-5, 3]) {
    beam(ctx, [x, 0, -5], [x, 0, 5], DARK);
    beam(ctx, [x, 0, 5], [x, 1, 7], DARK);
  }
  for (const z of [-3, 0, 3]) beam(ctx, [-5, 1, z], [3, 1, z], DARK);
  room(
    ctx,
    { ...at, y: 2, h: 2 },
    { wall: WOOD, floor: "dark_oak_planks", post: POST },
  );
  gable(
    ctx,
    { ...at, y: 4 },
    { ridge: "z", kit: cutCopper("waxed_oxidized"), infill: WOOD },
  );
  ctx.fill({ x: -4, y: 1, z: 4, w: 7, h: 1, d: 2 }, WOOD);
  door(ctx, [1, 2, 3], "front", "spruce_door");
  porthole(ctx, [-2, 3, 3], "front");
  ctx.fill({ x: -4, y: 3, z: -1, w: 1, h: 1, d: 2 }, "glass_pane");
  ctx.fill({ x: 2, y: 3, z: -1, w: 1, h: 1, d: 2 }, "glass_pane");
  for (const x of [-4, 2]) ctx.set(x, 2, 5, "spruce_fence");
  lantern(ctx, [-4, 3, 5], false);
  ctx.set(1, 0, 6, WOOD);
  ctx.set(1, 1, 6, "spruce_stairs[facing=north]");
  ctx.set(1, 0, 7, "spruce_stairs[facing=north]");
  // Inside: the stove, a bunk, and the map still open on the table.
  ctx.set(-3, 2, -3, "red_bed[facing=west,part=head]");
  ctx.set(-2, 2, -3, "red_bed[facing=west,part=foot]");
  ctx.set(1, 2, -3, "blast_furnace[facing=south,lit=false]");
  ctx.set(0, 2, -3, "barrel[facing=up]");
  ctx.set(-3, 2, 1, "cartography_table");
  ctx.set(-3, 2, 0, "spruce_stairs[facing=west]");
  ctx.set(1, 2, -1, "chest[facing=west,type=single]");
  beam(ctx, [-4, 4, -1], [2, 4, -1], DARK);
  lantern(ctx, [1, 3, -1], true);
}

/** A breaking wave of ice: it climbs from the back left and curls over. */
function wave(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-10, 0, -10, 9, 8, 2])) {
    if (ctx.get(x, y, z) !== ctx.KEEP) continue;
    const lip = ctx.noise(x * 2, 7, { scale: 4 }) * 2;
    const crest = 7.6 - Math.abs(x + 2) * 0.55 + lip * 0.5;
    const t = y / Math.max(1, crest);
    if (t > 1) continue;
    // The face leans back at half height and hangs forward at the crest.
    const face = -6.4 + 3.6 * t * t * t - 1.6 * Math.sin(t * Math.PI);
    const back = -10 + 4.2 * t * t;
    if (z > face || z < back) continue;
    const band = ctx.noise(x * 1.5 + y, y * 5 + z, { scale: 3 });
    const inner = face - z < 1.2 ? "blue_ice" : "packed_ice";
    ctx.set(
      x,
      y,
      z,
      t > 0.86 ? "snow_block" : band > 0.6 ? "light_blue_stained_glass" : inner,
    );
  }
}

/** A second sled, still tied on behind, with its load under a cover. */
function trailer(ctx: BuildContext): void {
  for (const x of [5, 8]) beam(ctx, [x, 0, -3], [x, 0, 3], DARK);
  ctx.fill({ x: 5, y: 1, z: -2, w: 4, h: 1, d: 5 }, WOOD);
  ctx.fill({ x: 5, y: 2, z: -2, w: 2, h: 2, d: 2 }, "barrel[facing=south]");
  ctx.fill({ x: 7, y: 2, z: -2, w: 2, h: 1, d: 2 }, "hay_block[axis=x]");
  ctx.fill({ x: 5, y: 2, z: 1, w: 3, h: 1, d: 1 }, "hay_block[axis=x]");
  ctx.fill(
    { x: 5, y: 4, z: -2, w: 2, h: 1, d: 2 },
    "smooth_quartz_slab[type=bottom]",
  );
  ctx.fill(
    { x: 7, y: 3, z: -2, w: 2, h: 1, d: 2 },
    "smooth_quartz_slab[type=bottom]",
  );
}

export function snowHouse(ctx: BuildContext): void {
  house(ctx);
  trailer(ctx);
  wave(ctx);
  tent(ctx, [-7, 0, 5], 3);
  deadFire(ctx, [6, 0, 7]);
  drift(ctx, [-8, 0], [2, 3], 1.8);
  drift(ctx, [6, -5], [4, 2], 2.2);
}
