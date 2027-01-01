/** The storm squares: a mast that draws the lightning, or a cistern for the rain. */
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { BEHIND } from "./frame.ts";
import {
  basin,
  BELL,
  disc,
  HUNG,
  pave,
  pillar,
  type Place,
  turns,
} from "./ground.ts";
import { wedge } from "./roofs.ts";
import { benches, cover, type Square } from "./squares.ts";

function tuffPaving(place: Place): void {
  const { ctx } = place;
  const slabs = ctx.mat.noise(
    [
      ["tuff_bricks", 4],
      ["polished_tuff", 3],
      ["cobbled_deepslate", 2],
    ],
    { scale: 2 },
  );
  // Copper strips lead out from the middle, like the points of a compass.
  pave(place, (x, z, r) =>
    (x === 0 || z === 0) && r < 6.5 ? "waxed_exposed_cut_copper" : slabs,
  );
  for (const [x, z] of turns([5, 5]))
    pillar(
      ctx,
      [x, 0, z],
      [
        "deepslate_bricks",
        "deepslate_brick_wall",
        "deepslate_brick_wall",
        "waxed_exposed_copper_bulb[lit=true]",
        "waxed_exposed_cut_copper_slab[type=bottom]",
      ],
    );
}

const ROD: Material = "waxed_lightning_rod[facing=up]";

const vaneMast: Square = (place) => {
  const { ctx, palette } = place;
  tuffPaving(place);
  for (const [x, z, r] of disc(3.3)) {
    ctx.set(
      x,
      0,
      z,
      r > 2.4 ? "tuff_brick_slab[type=bottom]" : "deepslate_bricks",
    );
    if (r < 1.5) ctx.set(x, 1, z, "polished_deepslate");
  }
  const post = ctx.mat.axis(palette.post, "y");
  for (let y = 1; y < 13; y += 1) ctx.set(0, y, 0, post);
  for (const [x, z, out] of turns([0, 1]))
    ctx.set(
      x,
      2,
      z,
      ctx.mat.stairs("deepslate_brick_stairs", { ascend: BEHIND[out] }),
    );
  ctx.set(0, 13, 0, "waxed_exposed_cut_copper");
  ctx.set(0, 14, 0, ROD);
  // The vane: a tail on one side, and a point on the other.
  const copper = "waxed_exposed_cut_copper";
  for (let x = -3; x <= 3; x += 1) if (x !== 0) ctx.set(x, 10, 0, copper);
  for (const [x, y] of [
    [-4, 11],
    [-3, 11],
    [-4, 9],
    [-3, 9],
    [-4, 10],
    [3, 11],
    [3, 9],
  ] as const)
    ctx.set(x, y, 0, copper);
  ctx.set(4, 10, 0, `${copper}_slab[type=top]`);
  for (const z of [1, 2]) ctx.set(0, 6, z, ctx.mat.axis(palette.beam, "z"));
  ctx.set(0, 5, 2, BELL);
  ctx.set(
    0,
    5,
    1,
    ctx.mat.stairs(palette.stairs, { ascend: "back", half: "top" }),
  );
  ctx.set(0, 6, -1, ctx.mat.axis(palette.beam, "z"));
  ctx.set(0, 5, -1, HUNG);
  benches(place, 5);
};

const rainCistern: Square = (place) => {
  const { ctx, palette } = place;
  tuffPaving(place);
  basin(
    place,
    (x, z) => Math.max(Math.abs(x), Math.abs(z)) <= 2,
    "deepslate_brick_wall",
  );
  const post = ctx.mat.axis(palette.post, "y");
  for (const [x, z] of turns([2, 2]))
    for (let y = 0; y < (z < 0 ? 9 : 5); y += 1) ctx.set(x, y, z, post);
  cover(
    place,
    wedge([-2, -2, 2, 2], {
      high: "back",
      from: 6,
      to: 10,
      over: 1.5,
      thick: 1.5,
    }),
  );
  for (let x = -1; x <= 1; x += 1) {
    ctx.set(x, 4, 2, ctx.mat.axis(palette.beam, "x"));
    ctx.set(x, 8, -2, ctx.mat.axis(palette.beam, "x"));
    ctx.set(x, 4, -2, ctx.mat.axis(palette.beam, "x"));
  }
  ctx.set(0, 3, 2, BELL);
  ctx.set(0, 3, -2, HUNG);
  for (let y = 8; y < 13; y += 1)
    if (ctx.get(0, y, -3) === ctx.KEEP && ctx.get(0, y - 1, -3) !== ctx.KEEP) {
      ctx.set(0, y, -3, "waxed_exposed_cut_copper");
      ctx.set(0, y + 1, -3, ROD);
      break;
    }
  benches(place, 5);
};

export const stormSquares = [vaneMast, rainCistern] as const;
