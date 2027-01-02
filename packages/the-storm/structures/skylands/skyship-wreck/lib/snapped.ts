/** Broken over a rock: both halves hang down from the break like a bent back. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { square } from "./planking.ts";
import { mast, outboard, sail } from "./rig.ts";
import {
  boiler,
  bunk,
  charts,
  hang,
  heap,
  set,
  strongroom,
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
import { decks, hull, jag, type Part } from "./ship.ts";

const AFT: Pose = { at: [1, 16, -5], pitch: -17, roll: 5 };
const HEAD: Pose = { at: [-1, 15, 4], pitch: 30, yaw: -9, roll: -7 };
const aft: Part = (u, v, w) => w < jag(u, v) - 1;
const head: Part = (u, v, w) => w > 1 + jag(v, u);

/** The rock she came down on: a leaning tooth, wide at the foot. */
function tooth(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-14, -6, -11, 14, 10, 11])) {
    const up = Math.max(0, y) / 11;
    const rough = ctx.noise(x * 1.5 + y, z * 1.5 - y, { scale: 4, salt: 3 });
    const rx = 11.5 * (1 - up * 0.72) + rough * 3 - 1.5;
    const rz = 7.5 * (1 - up * 0.72) + rough * 3 - 1.5;
    if (Math.hypot((x - up * 2) / rx, (z + 0.5) / rz) > 1) continue;
    if (ctx.get(x, y, z) !== ctx.KEEP) continue;
    const layer = (y + Math.round(rough * 4)) % 5 === 0;
    ctx.set(
      x,
      y,
      z,
      layer ? "andesite" : rough > 0.55 ? "cobblestone" : "stone",
    );
  }
}

const canvas = (u: number, down: number): string => {
  const star = Math.hypot(u, down - 5);
  if (star < 3.2) return star < 1.6 ? "orange_wool" : "cyan_wool";
  return "white_wool";
};

const STERN_HALF: Piece = { pose: AFT, part: aft };
const BOW_HALF: Piece = { pose: HEAD, part: head };
const SADDLE = 9;

/** Up the cleft between the two halves, to where she broke. */
function climb(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([4, 0, -3, 16, 10, 1])) {
    const tread = Math.min(x > 9 ? Math.min(17 - x, 5) : 15 - x, SADDLE);
    // Rock at both sides, too high to step over.
    const side = z === -3 || z === 1;
    if (side && y < tread + 2) stow(ctx, [x, y, z], "cobblestone");
    else if (!side && y < tread) ctx.set(x, y, z, "stone");
  }
  ctx.fill({ x: -3, y: SADDLE - 1, z: -4, w: 9, h: 1, d: 6 }, "stone");
  ctx.fill({ x: -3, y: SADDLE, z: -4, w: 9, h: 5, d: 6 }, ctx.AIR);
  stair(ctx, { from: [16, 0, -2], up: "left", steps: 5, wide: 3 });
  stair(ctx, { from: [9, 5, -2], up: "left", steps: 4, wide: 3 });
  // The broken edge beside the way in: too high to hop over.
  for (const [x, z] of [
    [5, 3],
    [6, 2],
  ] as const)
    for (const y of [SADDLE, SADDLE + 1])
      stow(ctx, [x, y, z], "cobblestone_wall");
  for (const at of [
    [5, SADDLE, 0],
    [17, 0, 1],
  ] as const) {
    const [x, y, z] = at;
    ctx.set(x, y, z, "cobblestone_wall");
    lantern(ctx, [x, y + 1, z], false);
  }
}

/** The hold, where the boiler stands, and the captain's cabin over it. */
function sternRooms(ctx: BuildContext): void {
  const hold = 7;
  const cabin = 12;
  level(ctx, STERN_HALF, {
    y: SADDLE,
    z: [-7, -3],
    high: 5,
    bed: true,
  });
  level(ctx, STERN_HALF, {
    y: hold,
    z: [-20, -8],
    high: 5,
    bed: true,
  });
  level(ctx, STERN_HALF, { y: cabin, z: [-20, -13], high: 9 });
  level(ctx, STERN_HALF, { y: cabin, z: [-26, -21], high: 9, bed: true });
  bulkhead(ctx, STERN_HALF, { z: -12, y: cabin, high: 7 }, "smooth_quartz");
  porthole(ctx, [2, cabin + 4, -12], "front", "yellow_stained_glass");
  const up = { from: [-2, hold, -14], up: "back", steps: 5 } as const;
  stair(ctx, { from: [0, hold, -9], up: "front", steps: 2, wide: 3 });
  stair(ctx, up);
  stairRail(ctx, up, "dark_oak_fence");
  boiler(ctx, [3, hold, -17]);
  heap(
    ctx,
    [4, hold, -12],
    [
      [0, 0, 2],
      [0, 1, 3],
      [0, 2, 1],
      [-1, 1, 1],
    ],
  );
  heap(
    ctx,
    [-3, hold, -20],
    [
      [1, 0, 2],
      [2, 0, 3],
      [3, 0, 1],
      [2, 1, 1],
    ],
  );
  hang(ctx, [1, hold + 3, -14]);
  cabinFittings(ctx, cabin);
}

/** Everything still where the captain left it, down to the chair. */
function cabinFittings(ctx: BuildContext, y: number): void {
  strongroom(ctx, [1, y, -26]);
  bunk(ctx, [5, y, -23], "cyan");
  charts(ctx, [-4, y, -22]);
  set(ctx, [
    [-3, y, -21, "dark_oak_stairs[facing=east]"],
    [6, y, -20, "bookshelf"],
    [6, y + 1, -20, "bookshelf"],
    [6, y, -19, "bookshelf"],
    [6, y, -18, "chiseled_bookshelf[facing=west]"],
    [2, y, -19, "dark_oak_planks"],
    [3, y, -19, "dark_oak_planks"],
    [2, y, -18, "dark_oak_planks"],
    [3, y, -18, "dark_oak_planks"],
    [2, y + 1, -18, "white_candle[candles=3,lit=true]"],
    [3, y + 1, -19, "flower_pot"],
    [4, y, -18, "dark_oak_stairs[facing=east]"],
    [2, y, -16, "dark_oak_stairs[facing=south]"],
    [6, y, -14, "lectern[facing=west,has_book=false]"],
  ]);
  for (const [x, z] of [
    [-2, -22],
    [3, -15],
  ] as const)
    hang(ctx, [x, y + 4, z]);
}

/** The crew's berth in the bow: four bunks, and one sea chest. */
function bowRooms(ctx: BuildContext): void {
  const berth = 4;
  level(ctx, BOW_HALF, { y: SADDLE, z: [0, 2], high: 5, bed: true });
  level(ctx, BOW_HALF, { y: berth, z: [3, 17], high: 5, bed: true });
  stair(ctx, { from: [-3, berth, 7], up: "back", steps: 5, wide: 3 });
  bunk(ctx, [-4, berth, 10], "orange");
  bunk(ctx, [-4, berth, 13], "orange");
  bunk(ctx, [1, berth, 10], "white");
  set(ctx, [
    [0, berth, 14, "barrel[facing=up]"],
    [0, berth + 1, 14, "white_candle[candles=2,lit=true]"],
    [0, berth, 13, "spruce_stairs[facing=south]"],
    [1, berth, 8, "barrel[facing=west]"],
  ]);
  ctx.set(-3, berth, 16, "chest[facing=north,type=single]");
  hang(ctx, [-2, berth + 3, 11]);
}

export function snapped(ctx: BuildContext): void {
  hull(ctx, AFT, aft);
  decks(ctx, AFT, aft);
  outboard(ctx, AFT, aft);
  hull(ctx, HEAD, head);
  decks(ctx, HEAD, head);
  outboard(ctx, HEAD, head);
  mast(ctx, AFT, {
    w: -4,
    from: -7,
    to: 22,
    yards: [
      [19, 8],
      [9, 9],
    ],
    nest: 15,
  });
  sail(ctx, AFT, { w: -4, top: 19, drop: 10, half: 8 }, canvas);
  mast(ctx, HEAD, { w: 8, from: -6, to: 9, yards: [] });
  tooth(ctx);
  sternRooms(ctx);
  bowRooms(ctx);
  climb(ctx);
  plough(ctx, [
    { at: [-3, 13], size: [8, 11], deep: 1, rim: 2 },
    { at: [1, -24], size: [6, 7], deep: 1, rim: 1.6 },
  ]);
  scraps(ctx, [
    { to: [20, 0, 9], turn: { roll: 75, yaw: 30 }, from: [6, -2, 4], r: 4 },
    { to: [15, 1, 18], turn: { roll: 20, yaw: 70 }, from: [6, -3, -3], r: 3 },
    {
      to: [-18, 0, 3],
      turn: { roll: -80, yaw: -20 },
      from: [-6, -2, 2],
      r: 3.5,
    },
  ]);
  litter(ctx, [
    [19, 3, "barrel[facing=west]"],
    [22, -6, "stripped_spruce_log[axis=x]"],
    [23, -6, "stripped_spruce_log[axis=x]"],
    [14, 11, "hay_block[axis=x]"],
    [17, 14, "orange_wool"],
    [-14, 9, "barrel[facing=up]"],
    [-16, -8, "dark_oak_log[axis=z]"],
    [-16, -7, "dark_oak_log[axis=z]"],
  ]);
  square(ctx, [1, 6, 4], [-3, 5, 20]);
}
