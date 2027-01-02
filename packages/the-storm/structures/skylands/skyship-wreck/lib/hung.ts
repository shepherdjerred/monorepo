/** Hung in her own rigging, inside the fallen frame of the gas bag. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  lantern,
  type Cell,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { prune } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import { cage, chains } from "./cage.ts";
import { outboard } from "./rig.ts";
import { bunk, charts, hang, set, sternWall } from "./fittings.ts";
import { litter, scraps } from "./ground.ts";
import { bare, level, stair, stairRail, stow, type Piece } from "./rooms.ts";
import { decks, hull, YARD, type Part } from "./ship.ts";

const POSE: Pose = { at: [0, 19, 0], pitch: 13, roll: -10 };
const all: Part = () => true;
const SHIP: Piece = { pose: POSE, part: all };
const HOLD = 12;
const BERTH = 10;
const GALLERY = 17;
const CABIN = 22;
const WOOD = "stripped_spruce_wood";

/** A flight of the scaffold between two stringers with their rails. */
function scaffoldStair(ctx: BuildContext, from: Cell): void {
  stair(ctx, { from, up: "back", steps: 6 });
  const [x, y, z] = from;
  for (const side of [x - 1, x + 2])
    for (let i = 0; i < 6; i += 1) {
      ctx.set(side, y + i, z - i, "spruce_planks");
      // Two rails high, or there would be a gap at every step.
      for (const v of [1, 2]) ctx.set(side, y + i + v, z - i, "spruce_fence");
    }
}

/** The salvagers' stair up to the hole they sawed in her side. */
function scaffold(ctx: BuildContext): void {
  const [x, landing] = [9, 6];
  const boards = "spruce_planks";
  ctx.fill({ x, y: landing - 1, z: 9, w: 2, h: 1, d: 2 }, boards);
  ctx.fill({ x: 3, y: HOLD - 1, z: 0, w: 8, h: 1, d: 3 }, boards);
  ctx.fill({ x: 3, y: HOLD, z: 0, w: 8, h: 4, d: 3 }, ctx.AIR);
  scaffoldStair(ctx, [x, 0, 16]);
  scaffoldStair(ctx, [x, landing, 8]);
  for (const z of [9, 10])
    for (const side of [x - 1, x + 2]) rail(ctx, [side, landing, z]);
  for (let z = -1; z <= 2; z += 1) rail(ctx, [x + 2, HOLD, z]);
  // From her planking on: a gap at the hull is a fall to the ground.
  for (let at = 5; at < x + 2; at += 1) rail(ctx, [at, HOLD, -1]);
  for (let at = 5; at < x; at += 1) rail(ctx, [at, HOLD, 3]);
  for (const [px, top, pz] of [
    [x - 1, landing, 10],
    [x + 2, landing, 9],
    [x + 2, HOLD, 2],
    [x + 2, HOLD, -1],
    [x - 1, HOLD, 3],
    [x - 1, HOLD, -1],
  ] as const)
    trestle(ctx, [px, top, pz]);
}

/** A post under the rail, with a light on top. */
function trestle(ctx: BuildContext, [x, top, z]: Cell): void {
  for (let y = 0; y < top; y += 1)
    ctx.set(x, y, z, "stripped_spruce_log[axis=y]");
  lantern(ctx, [x, top + 1, z], false);
}

/** One length of hand rail on its plank. */
function rail(ctx: BuildContext, [x, y, z]: Cell): void {
  if (!bare(ctx, [x, y, z])) return;
  ctx.set(x, y - 1, z, "spruce_planks");
  ctx.set(x, y, z, "spruce_fence");
}

/** Where they worked: the hold, a gallery over it, and bunks in the bow. */
function holdRooms(ctx: BuildContext): void {
  level(ctx, SHIP, { y: HOLD, z: [-12, 5], high: 5, bed: true });
  level(ctx, SHIP, { y: BERTH, z: [6, 15], high: 5, bed: true });
  level(ctx, SHIP, { y: GALLERY, z: [-13, -7], high: 5 });
  stair(ctx, { from: [-2, BERTH, 7], up: "back", steps: 2, wide: 3 });
  bunk(ctx, [-3, BERTH, 8], "white");
  bunk(ctx, [-3, BERTH, 11], "orange");
  bunk(ctx, [1, BERTH, 10], "white");
  ctx.set(-1, BERTH, 13, "chest[facing=north,type=single]");
  hang(ctx, [-1, BERTH + 4, 9]);
  hang(ctx, [0, HOLD + 4, 1]);
  hang(ctx, [1, HOLD + 3, -8]);
  // Her copper, stripped and stacked to be carried off.
  for (const [x, z, high] of [
    [1, -5, 3],
    [2, -5, 2],
    [1, -4, 2],
    [2, -4, 3],
    [1, -3, 1],
  ] as const)
    for (let v = 0; v < high; v += 1)
      stow(ctx, [x, HOLD + v, z], "waxed_oxidized_cut_copper");
  set(ctx, [
    [-4, HOLD, 3, "crafting_table"],
    [-4, HOLD, 4, "stripped_spruce_log[axis=z]"],
    [-4, HOLD, 5, "stripped_spruce_log[axis=z]"],
    [-4, HOLD + 1, 4, "stripped_spruce_log[axis=z]"],
    [3, HOLD, 5, "grindstone[face=floor,facing=west]"],
    [-3, HOLD, -8, "barrel[facing=up]"],
    [0, GALLERY, -12, "barrel[facing=up]"],
    [1, GALLERY, -12, "barrel[facing=south]"],
    [2, GALLERY, -12, "hay_block[axis=y]"],
  ]);
}

function cabin(ctx: BuildContext): void {
  level(ctx, SHIP, { y: CABIN, z: [-24, -8], high: 5 });
  const first = { from: [-4, HOLD, -2], up: "back", steps: 5 } as const;
  const second = { from: [-4, GALLERY, -10], up: "back", steps: 5 } as const;
  for (const s of [first, second]) stair(ctx, s);
  for (const s of [first, second]) stairRail(ctx, s, "dark_oak_fence");
  // The gallery stops short, so the hold is seen from it.
  for (const x of [-6, -5, -2, -1, 0, 1, 2, 3, 4, 5])
    if (!bare(ctx, [x, GALLERY - 1, -7]))
      stow(ctx, [x, GALLERY, -7], "dark_oak_fence");
  sternWall(ctx, SHIP, [-1, CABIN, -20]);
  bunk(ctx, [2, CABIN, -18], "cyan");
  charts(ctx, [5, CABIN, -13]);
  set(ctx, [
    [4, CABIN, -13, "dark_oak_stairs[facing=west]"],
    [-5, CABIN, -17, "bookshelf"],
    [-5, CABIN + 1, -17, "bookshelf"],
    [-5, CABIN, -18, "bookshelf"],
    [1, CABIN, -12, "dark_oak_planks"],
    [1, CABIN, -11, "dark_oak_planks"],
    [1, CABIN + 1, -11, "white_candle[candles=3,lit=true]"],
    [2, CABIN, -11, "dark_oak_stairs[facing=east]"],
    [0, CABIN, -9, "lectern[facing=north,has_book=false]"],
  ]);
  hang(ctx, [0, CABIN + 3, -15]);
}

/** Their camp in her shadow, and what fell there before they came. */
function camp(ctx: BuildContext): void {
  beam(ctx, [-16, 0, 20], [-4, 0, 25], WOOD);
  beam(ctx, [13, 0, -22], [20, 0, -17], WOOD);
  litter(ctx, [
    [2, 18, "campfire[lit=false]"],
    [0, 18, "stripped_spruce_log[axis=z]"],
    [2, 20, "stripped_spruce_log[axis=x]"],
    [3, 20, "stripped_spruce_log[axis=x]"],
    [5, 12, "barrel[facing=up]"],
    [6, 12, "barrel[facing=west]"],
    [5, 11, "waxed_oxidized_cut_copper"],
    [-9, 21, "white_wool"],
    [-8, 21, "white_wool"],
    [-8, 20, "cyan_wool"],
    [-7, 21, "orange_wool"],
    [15, 9, "cyan_wool"],
    [16, 9, "white_wool"],
  ]);
  scraps(ctx, [
    {
      to: [-12, 0, 4],
      turn: { roll: -75, yaw: 25 },
      from: [-6, -2, 2],
      r: 3.5,
    },
    { to: [16, 0, -6], turn: { roll: 70, yaw: -30 }, from: [6, -2, 4], r: 3.5 },
  ]);
}

export function hung(ctx: BuildContext): void {
  hull(ctx, POSE, all);
  decks(ctx, POSE, all);
  outboard(ctx, POSE, all);
  cage(ctx);
  scaffold(ctx);
  // Loose ends of the frame go first, so that no chain holds one up.
  prune(ctx, YARD);
  chains(ctx, POSE);
  holdRooms(ctx);
  cabin(ctx);
  camp(ctx);
}
