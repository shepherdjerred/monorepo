/** Burnt out: her masts still up, her bow down to the bare frames. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import type { Kit } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Pose } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { square } from "./planking.ts";
import { mast, outboard, sail } from "./rig.ts";
import {
  boiler,
  bunk,
  charts,
  hang,
  heap,
  set,
  sternWall,
} from "./fittings.ts";
import { litter, plough, scraps } from "./ground.ts";
import {
  bulkhead,
  level,
  stair,
  stairRail,
  stow,
  type Piece,
} from "./rooms.ts";
import { decks, hull, keel, livery, type Paint, type Part } from "./ship.ts";

const POSE: Pose = { at: [0, 9, -1], pitch: -3, roll: 9 };
const SHIP: Piece = { pose: POSE, part: () => true };
const HOLD = 2;
const CABIN = 9;
const CHAR: Kit = {
  full: "polished_blackstone_bricks",
  stairs: "polished_blackstone_brick_stairs",
  slab: "polished_blackstone_brick_slab",
};
const SOOT: Kit = {
  full: "polished_blackstone",
  stairs: "polished_blackstone_stairs",
  slab: "polished_blackstone_slab",
};

/** How badly a place burnt: the fire began at the bow and blew aft. */
const heat = (u: number, v: number, w: number): number =>
  w * 0.11 +
  v * 0.05 +
  0.5 * Math.sin(w * 0.9 + u) * Math.cos(v * 0.8 + u * 0.5);

const burntPaint: Paint = (u, v, w) => {
  const h = heat(u, v, w);
  if (h > 0.9) return SOOT;
  return h > 0.25 ? CHAR : livery(u, v, w);
};

/** Forward only the frames and the lowest planks are left. */
const left: Part = (u, v, w) => {
  if (heat(u, v, w) < 1.1) return true;
  return Math.abs(Math.round(w) % 4) < 1 || v < keel(w) + 2.5;
};
const floor: Part = (u, v, w) => heat(u, v, w) < 0.9 || v < -6;

const ASH = (x: number, z: number): Material =>
  (x * 3 + z * 5) % 4 < 2 ? "polished_blackstone" : "gray_concrete";

/** The forehold, open to the sky, and the engine room where it began. */
function rooms(ctx: BuildContext): void {
  level(ctx, SHIP, { y: HOLD, z: [-1, 12], high: 5, floor: ASH, bed: true });
  level(ctx, SHIP, { y: HOLD, z: [-20, -2], high: 5, bed: true });
  bulkhead(
    ctx,
    SHIP,
    { z: -1, y: HOLD, high: 6, door: 1 },
    "polished_blackstone_bricks",
  );
  // The boiler burst towards the bow, and took its own front with it.
  boiler(ctx, [3, HOLD, -10]);
  for (const [x, y] of [
    [2, 0],
    [3, 0],
    [3, 1],
    [4, 1],
    [3, 2],
  ] as const)
    ctx.set(x, HOLD + y, -9, ctx.AIR);
  ctx.set(3, HOLD, -10, "magma_block");
  set(ctx, [
    [4, HOLD, -6, "waxed_weathered_cut_copper"],
    [2, HOLD, -4, "waxed_weathered_cut_copper_slab[type=bottom]"],
    [-2, HOLD, -3, "waxed_weathered_cut_copper_stairs[facing=west]"],
    [3, HOLD, 3, "polished_basalt[axis=x]"],
    [3, HOLD, 7, "waxed_weathered_cut_copper"],
    [-1, HOLD, 2, "black_wool"],
  ]);
  heap(
    ctx,
    [3, HOLD, -16],
    [
      [0, 0, 2],
      [-1, 0, 1],
      [0, 1, 1],
      [-1, -1, 3],
    ],
  );
  ctx.set(0, HOLD, -19, "chest[facing=south,type=single]");
  hang(ctx, [1, HOLD + 4, -5]);
  hang(ctx, [1, HOLD + 3, -15]);
}

/** The fire never reached the cabin: only smoke has been here. */
function cabin(ctx: BuildContext): void {
  level(ctx, SHIP, { y: CABIN, z: [-24, -8], high: 9 });
  const up = { from: [-2, HOLD, -8], up: "back", steps: 7 } as const;
  stair(ctx, up);
  stairRail(ctx, up, "dark_oak_fence");
  // The deck and the wall over it part here; close the seam.
  for (let x = -5; x <= 5; x += 1)
    stow(ctx, [x, CABIN + 4, -14], "smooth_quartz");
  sternWall(ctx, SHIP, [1, CABIN, -22]);
  bunk(ctx, [4, CABIN, -20], "cyan");
  charts(ctx, [-5, CABIN, -19]);
  set(ctx, [
    [-4, CABIN, -19, "dark_oak_stairs[facing=east]"],
    [5, CABIN, -16, "bookshelf"],
    [5, CABIN + 1, -16, "bookshelf"],
    [5, CABIN, -15, "bookshelf"],
    [3, CABIN, -12, "dark_oak_planks"],
    [3, CABIN, -11, "dark_oak_planks"],
    [3, CABIN + 1, -11, "white_candle[candles=3,lit=true]"],
    [2, CABIN, -12, "dark_oak_stairs[facing=west]"],
    [5, CABIN, -10, "lectern[facing=west,has_book=false]"],
  ]);
  hang(ctx, [1, CABIN + 3, -13]);
  hang(ctx, [1, CABIN + 5, -18]);
}

/** In over the burnt planks at her side, where the frames stand bare. */
function entry(ctx: BuildContext): void {
  ctx.fill({ x: -13, y: 0, z: 4, w: 8, h: 4, d: 3 }, ctx.AIR);
  ctx.fill({ x: -13, y: -1, z: 4, w: 9, h: 1, d: 3 }, "coarse_dirt");
  ctx.fill({ x: -5, y: HOLD, z: 4, w: 5, h: 4, d: 3 }, ctx.AIR);
  ctx.fill({ x: -3, y: HOLD - 1, z: 4, w: 3, h: 1, d: 3 }, "spruce_planks");
  stair(ctx, { from: [-5, 0, 4], up: "right", steps: 2, wide: 3 });
}

/** Scorched ground about the bow, and what the blast threw furthest. */
function ashes(ctx: BuildContext): void {
  scraps(
    ctx,
    [
      { to: [17, 0, 13], turn: { roll: 75, yaw: 35 }, from: [6, -2, 4], r: 4 },
      {
        to: [-15, 0, 15],
        turn: { roll: -75, yaw: 40 },
        from: [-6, -2, 9],
        r: 4,
      },
      {
        to: [18, 0, -8],
        turn: { roll: 75, yaw: -25 },
        from: [6, -2, -2],
        r: 3,
      },
    ],
    burntPaint,
  );
  litter(ctx, [
    [14, 5, "waxed_weathered_cut_copper"],
    [-17, 7, "waxed_weathered_cut_copper_stairs[facing=north]"],
    [9, 20, "polished_basalt[axis=x]"],
    [10, 20, "polished_basalt[axis=x]"],
    [11, 20, "polished_basalt[axis=x]"],
    [-9, 21, "black_wool"],
    [-16, -3, "barrel[facing=west]"],
    [16, 19, "gray_wool"],
  ]);
}

export function burnt(ctx: BuildContext): void {
  hull(ctx, POSE, left, burntPaint);
  decks(ctx, POSE, floor);
  outboard(ctx, POSE, (u, v, w) => heat(u, v, w) < 3);
  const ash = "polished_basalt";
  mast(ctx, POSE, { w: 13, from: -7, to: 21, yards: [[17, 6]] }, ash);
  mast(
    ctx,
    POSE,
    {
      w: 1,
      from: -8,
      to: 32,
      yards: [
        [28, 6],
        [18, 10],
      ],
      nest: 24,
    },
    ash,
  );
  mast(
    ctx,
    POSE,
    { w: -12, from: 4, to: 27, yards: [[22, 6]] },
    "dark_oak_wood",
  );
  sail(ctx, POSE, { w: 1, top: 18, drop: 9, half: 9 }, (u, down) =>
    down > 5 || u > 4 ? "black_wool" : "gray_wool",
  );
  sail(ctx, POSE, { w: -12, top: 22, drop: 10, half: 6 }, (_u, down) =>
    down > 6 ? "gray_wool" : "white_wool",
  );
  rooms(ctx);
  cabin(ctx);
  plough(ctx, [{ at: [1, -3], size: [10, 25], deep: 1, rim: 2 }]);
  entry(ctx);
  ashes(ctx);
  // Two bare frames at the stem that would read as a way up.
  square(ctx, [1, 3, 14], [1, 4, 15], [1, 5, 16], [3, 5, 13]);
  square(ctx, [-1, 6, 16], [-1, 7, 17], [-1, 8, 18]);
}
