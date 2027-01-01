/** The bath house: a warm hall over one pool, and a cave pool behind it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  door,
  lineRock,
  room,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  cutCopper,
  gable,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bathThings, bubbles, crust, cut, pool, vent } from "./water.ts";

const POST = "stripped_spruce_log";
const DARK = "stripped_dark_oak_log";

function hall(ctx: BuildContext): void {
  const at = { x: -5, z: 1, w: 11, d: 7 };
  room(
    ctx,
    { ...at, y: 0, h: 3 },
    {
      wall: "calcite",
      floor: "polished_andesite",
      post: POST,
      base: "stone_bricks",
    },
  );
  gable(
    ctx,
    { ...at, y: 3 },
    { ridge: "x", kit: cutCopper("waxed_oxidized"), infill: "spruce_planks" },
  );
  for (const x of [-2, 2]) {
    ctx.fill({ x, y: 0, z: 7, w: 1, h: 3, d: 1 }, POST);
    ctx.fill({ x: x < 0 ? -4 : 3, y: 1, z: 7, w: 2, h: 1, d: 1 }, "glass_pane");
    beam(ctx, [x, 3, 1], [x, 3, 7], DARK);
    lantern(ctx, [x, 2, 4], true);
  }
  door(ctx, [0, 0, 7], "front", "spruce_door");
  porthole(ctx, [-5, 4, 4], "left");
  porthole(ctx, [5, 4, 4], "right");
  // The bath itself, tiled, two deep in the middle.
  pool(
    ctx,
    [-4, 1, 4, 7],
    (x, z) => (Math.abs(x) < 3 && z > 2 && z < 6 ? 2 : 0),
    { top: -1, lip: "dark_prismarine" },
  );
  for (const x of [-4, 4])
    for (const z of [3, 5])
      ctx.set(x, 0, z, `spruce_stairs[facing=${x < 0 ? "west" : "east"}]`);
  ctx.set(4, 0, 6, "cauldron");
  ctx.set(-4, 0, 6, "chest[facing=east,type=single]");
  bathThings(ctx, [2, 0, 2]);
}

/** Behind the back wall the ground falls into the grotto the water comes from. */
function grotto(ctx: BuildContext): void {
  const wall = crust(ctx);
  cut(
    ctx,
    [-8, -4, -9, 8, -1, -3],
    (x, y, z) =>
      ((x - 1) / 6.4) ** 2 + ((z + 5) / 3.4) ** 2 + ((y + 4) / 2.9) ** 2 < 1,
  );
  pool(
    ctx,
    [-6, -8, 8, -3],
    (x, z) => (((x - 2) / 4.6) ** 2 + ((z + 5.5) / 2.3) ** 2 < 1 ? 2 : 0),
    { top: -5, lip: wall },
  );
  // Steps down from the hall, past the back door.
  ctx.fill({ x: -5, y: 0, z: -3, w: 4, h: 3, d: 4 }, "stone_bricks");
  ctx.fill(
    { x: -5, y: 3, z: -3, w: 4, h: 1, d: 4 },
    "waxed_oxidized_cut_copper_slab[type=bottom]",
  );
  for (let i = 0; i < 4; i += 1) {
    const [y, z] = [-1 - i, -i];
    const tread = { x: -4, y, z, w: 2, h: 1, d: 1 };
    ctx.fill({ ...tread, h: i === 0 ? 3 : 4 }, ctx.AIR);
    ctx.fill({ ...tread, y: y - 1 }, "stone_bricks");
    ctx.fill(tread, "stone_brick_stairs[facing=south]");
  }
  // Daylight falls on the pool through a hole with a kerb round it.
  for (const [x, , z] of cellsIn([-1, 0, -9, 5, 0, -2])) {
    const r = Math.hypot(x - 2, z + 5.5);
    if (r < 1.8) ctx.fill({ x, y: -2, z, w: 1, h: 2, d: 1 }, ctx.AIR);
    else if (r < 2.9) ctx.set(x, 0, z, wall);
  }
  lineRock(ctx, [-9, -7, -9, 9, -1, -1], wall);
}

export function bathHouse(ctx: BuildContext): void {
  grotto(ctx);
  hall(ctx);
  ctx.fill({ x: -4, y: 0, z: 1, w: 2, h: 2, d: 1 }, ctx.AIR);
  bubbles(ctx, [0, -1, 4], 2);
  vent(ctx, [7, 0, -1], 5);
  lantern(ctx, [-3, -4, -8], false);
}
