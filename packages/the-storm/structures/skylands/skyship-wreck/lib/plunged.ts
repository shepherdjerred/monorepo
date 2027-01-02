/** Nose down in the ground, her stern castle forty blocks up. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { mast, outboard, sail } from "./rig.ts";
import {
  bunk,
  charts,
  galley,
  hang,
  heap,
  set,
  strongroom,
} from "./fittings.ts";
import { litter, plough, scraps } from "./ground.ts";
import { bulkhead, level, stair, stairRail, type Piece } from "./rooms.ts";
import { decks, hull, type Part } from "./ship.ts";

const POSE: Pose = { at: [0, 14, -1], pitch: 56, roll: 4 };
const all: Part = () => true;

const SHIP: Piece = { pose: POSE, part: all };

/** Four true floors, one over the other, up her whole length. */
const FLOORS = { nose: 0, hold: 7, galley: 14, cabin: 19 } as const;
const STAIRS = [
  { from: [-2, FLOORS.nose, 2], up: "back", steps: 7 },
  { from: [2, FLOORS.hold, -2], up: "back", steps: 7 },
  { from: [-3, FLOORS.galley, -7], up: "back", steps: 5 },
] as const;

/** She stands like a tower, and like a tower she has been lived in. */
function lodgings(ctx: BuildContext): void {
  for (const [y, back, front] of [
    [FLOORS.nose, -8, 12],
    [FLOORS.hold, -14, 8],
    [FLOORS.galley, -20, 5],
    [FLOORS.cabin, -26, 0],
  ] as const)
    level(ctx, SHIP, {
      y,
      z: [back, front],
      high: 6,
      ...(y === FLOORS.nose ? { bed: true } : {}),
    });
  for (const s of STAIRS) stair(ctx, s);
  // Room for two to step off at the top of the last stair.
  ctx.fill({ x: -3, y: FLOORS.cabin, z: -13, w: 1, h: 2, d: 1 }, ctx.AIR);
  for (const s of STAIRS) stairRail(ctx, s, "spruce_fence");
  const { nose, hold, galley: mess, cabin } = FLOORS;
  // Her side stands in steps right behind this rail: one post is not enough.
  ctx.fill({ x: -3, y: hold + 1, z: -4, w: 1, h: 2, d: 2 }, "spruce_fence");
  set(ctx, [
    [2, nose, 2, "barrel[facing=up]"],
    [2, nose + 1, 2, "barrel[facing=west]"],
    [1, nose, 10, "orange_wool"],
  ]);
  hang(ctx, [1, nose + 3, 2]);
  // All her cargo ran forward when she went down.
  const columns = [];
  for (let x = -4; x <= 4; x += 1)
    for (const z of [3, 4])
      columns.push([x, z, 1 + ((x * x + z * 3) % 4)] as const);
  heap(ctx, [0, hold, 0], columns);
  hang(ctx, [0, hold + 4, -4]);
  galley(ctx, [-2, mess, -2], [-5, -7]);
  ctx.set(4, mess, -2, "chest[facing=west,type=single]");
  set(ctx, [
    [3, mess, -1, "barrel[facing=up]"],
    [0, mess, -12, "barrel[facing=up]"],
    [1, mess, -12, "barrel[facing=south]"],
    [2, mess, -2, "hay_block[axis=x]"],
  ]);
  hang(ctx, [0, mess + 3, -6]);
  bulkhead(ctx, SHIP, { z: -5, y: cabin, high: 7 }, "smooth_quartz");
  porthole(ctx, [1, cabin + 4, -5], "back", "yellow_stained_glass");
  strongroom(ctx, [1, cabin, -6], "north");
  bunk(ctx, [4, cabin, -9], "cyan");
  charts(ctx, [3, cabin, -11]);
  set(ctx, [
    [3, cabin, -13, "bookshelf"],
    [3, cabin + 1, -13, "bookshelf"],
    [2, cabin, -10, "dark_oak_stairs[facing=west]"],
  ]);
}

/** The hole in her side at the ground, and the path through the thrown earth. */
function breach(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([2, 0, 5, 16, 4, 8]))
    if (y < 3 || (z > 5 && z < 8) || x > 5) ctx.set(x, y, z, ctx.AIR);
}

/** Her foremast and some of her planks, thrown ahead of her. */
function wreckage(ctx: BuildContext): void {
  beam(ctx, [-16, 0, 22], [2, 0, 25], "dark_oak_wood");
  beam(ctx, [-9, 0, 18], [-6, 0, 27], "dark_oak_wood");
  scraps(ctx, [
    { to: [17, 0, 14], turn: { roll: 75, yaw: 50 }, from: [6, -2, 4], r: 4 },
    {
      to: [-17, 0, 8],
      turn: { roll: -70, yaw: 15 },
      from: [-6, -2, 2],
      r: 3.5,
    },
    { to: [14, 1, -12], turn: { roll: 25, yaw: 60 }, from: [6, -3, -3], r: 3 },
  ]);
  litter(ctx, [
    [-12, 21, "white_wool"],
    [-11, 21, "white_wool"],
    [-11, 20, "cyan_wool"],
    [-4, 22, "white_wool"],
    [18, 7, "barrel[facing=west]"],
    [15, 19, "hay_block[axis=z]"],
  ]);
}

export function plunged(ctx: BuildContext): void {
  hull(ctx, POSE, all);
  decks(ctx, POSE, all);
  outboard(ctx, POSE, all);
  mast(ctx, POSE, {
    w: -4,
    from: -7,
    to: 22,
    yards: [
      [18, 9],
      [10, 10],
    ],
  });
  sail(ctx, POSE, { w: -4, top: 18, drop: 13, half: 9 }, (u, down) =>
    down % 6 < 2 && Math.abs(u) < 7 ? "cyan_wool" : "white_wool",
  );
  lodgings(ctx);
  plough(ctx, [{ at: [0, 6], size: [9, 11], deep: 0, rim: 4 }]);
  breach(ctx);
  wreckage(ctx);
}
