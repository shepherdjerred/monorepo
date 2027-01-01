/** A prayer mill: four sails turn the prayers written on them into the wind. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  cutCopper,
  lantern,
  planks,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const HUB = 8;
const FRONT = 4;

function tower(ctx: BuildContext): void {
  const stone = ctx.mat.noise(
    [
      ["stone_bricks", 4],
      ["andesite", 2],
      ["cobblestone", 1],
    ],
    { scale: 2 },
  );
  for (const [x, y, z] of cellsIn([-4, 0, -4, 4, 9, 4])) {
    const outer = y < 2 ? 3.9 : 3.3;
    const r = Math.hypot(x, z);
    if (r >= outer) continue;
    const wall = y < 4 ? stone : "calcite";
    ctx.set(x, y, z, r > 2.4 || y > 4 ? wall : ctx.AIR);
  }
  // Four ribs, and a band where the stone stops.
  for (const [x, z] of [
    [-2, -2],
    [2, -2],
    [-2, 2],
    [2, 2],
  ] as const)
    beam(
      ctx,
      [x * 1.5, 2, z * 1.5],
      [x * 1.5, 9, z * 1.5],
      "stripped_spruce_log",
    );
  fitSolid(ctx, {
    bounds: [-5, 9, -5, 5, 13, 5],
    // The eaves start outside the wall, so the two close without a gap.
    inside: (x, y, z) => {
      const r = Math.hypot(x - 0.5, z - 0.5);
      return y < 10 ? r < 4.7 : r < 4.7 - (y - 10) * 1.35;
    },
    kit: cutCopper("waxed_oxidized"),
  });
  for (const [x, , z] of cellsIn([-3, -1, -3, 3, -1, 5]))
    if (Math.hypot(x, z) < 3.5 || (Math.abs(x) < 2 && z > 0))
      ctx.set(x, -1, z, "polished_andesite");
  ctx.fill({ x: 0, y: 0, z: 2, w: 1, h: 2, d: 2 }, ctx.AIR);
  for (const x of [-1, 1]) ctx.set(x, 1, 3, "chiseled_stone_bricks");
  ctx.set(0, 2, 3, "chiseled_stone_bricks");
}

function sails(ctx: BuildContext): void {
  const wood = planks("dark_oak");
  porthole(ctx, [0, HUB, FRONT], "z", "waxed_copper_bulb[lit=true]");
  ctx.fill(
    { x: 0, y: HUB, z: 1, w: 1, h: 1, d: 3 },
    "stripped_dark_oak_log[axis=z]",
  );
  // Each sail trails its spar, clockwise.
  for (const [ux, uy] of [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as const)
    for (let i = 2; i <= 5; i += 1) {
      const [x, y] = [ux * i, HUB + uy * i];
      const axis = ux === 0 ? "y" : "x";
      ctx.set(x, y, FRONT, ctx.mat.axis("stripped_dark_oak_log", axis));
      const cloth = i === 4 ? "waxed_weathered_cut_copper" : "smooth_quartz";
      ctx.set(x + uy, y - ux, FRONT, i === 2 ? wood.full : cloth);
    }
}

export function prayerMill(ctx: BuildContext): void {
  tower(ctx);
  sails(ctx);
  lantern(ctx, [0, 4, 0], true);
  ctx.set(0, 0, -2, "chest[facing=south,type=single]");
  ctx.set(
    -1,
    0,
    -2,
    "chiseled_bookshelf[facing=south,slot_0_occupied=true,slot_2_occupied=true,slot_4_occupied=true]",
  );
  ctx.set(1, 0, -2, "lectern[facing=south]");
  ctx.set(-2, 0, 0, "decorated_pot");
  ctx.set(2, 0, 0, "spruce_stairs[facing=east]");
  // Strips of prayer cloth on poles, one on each side.
  for (const x of [-5, 5]) {
    beam(ctx, [x, 0, -3], [x, 3, -3], "spruce_fence");
    ctx.set(x, 4, -3, "orange_banner[rotation=8]");
  }
}
