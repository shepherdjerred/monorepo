/** The stepwell: a square pit in two tiers, with stalls and stores in its walls. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { dome } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  cutCopper,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { shut, stall } from "./stalls.ts";
import {
  archway,
  bank,
  brick,
  dig,
  drift,
  PALE,
  parapet,
  rock,
  steps,
  TRIM,
} from "./stone.ts";

const UPPER = -5;
const LOWER = -10;
const far = (x: number, z: number): number =>
  Math.max(Math.abs(x), Math.abs(z));

/** What a cell of the pit is, or nothing where the ground is left as it was. */
function pitCell(out: number, y: number, wall: Material): Material | undefined {
  const half = y >= UPPER ? 8 : 5;
  if (out <= half) return "air";
  if (y === -1) return TRIM;
  if (y === UPPER - 1 && out <= 8) return out === 6 ? TRIM : PALE;
  return out === half + 1 ? wall : undefined;
}

function pit(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-10, LOWER, -10, 10, -1, 10])) {
    const cell = pitCell(far(x, z), y, wall);
    if (cell !== undefined) ctx.set(x, y, z, cell);
  }
  for (const [x, y, z] of cellsIn([-6, -14, -6, 6, LOWER - 1, 6])) {
    const out = far(x, z);
    const wet = out <= 3 && y > -14;
    ctx.set(x, y, z, wet ? "water[level=0]" : basin(out, y));
  }
  dig(ctx, [-8, 0, -8, 8, 3, 8]);
}
function basin(out: number, y: number): string {
  if (out <= 4 && y < LOWER - 1) return "dark_prismarine";
  return out === 4 ? TRIM : PALE;
}

/**
 * Where an upper flight is let into the wall of the pit, `u` along the flight
 * and `w` out from the middle, so that the ledge below it stays clear.
 */
function recess(ctx: BuildContext, side: number): void {
  const wall = brick(ctx);
  for (const [u, y, w] of cellsIn([-9, UPPER - 1, 9, -2, 0, 10])) {
    const open = w === 9 && u > -9;
    const face = { [0]: "sandstone_wall", [-1]: TRIM }[y] ?? wall;
    const cell = open ? ctx.AIR : face;
    ctx.set(u * side, y, w * side, y < UPPER ? PALE : cell);
  }
}

/** The two stairheads, where the rim is open. */
function head(x: number, z: number): boolean {
  const out = -z * Math.sign(x);
  return Math.abs(x) < 9 ? out >= 9 && Math.abs(x) > 1 : out >= 8;
}

/** Two ways down, each two blocks wide, from opposite corners of the pit. */
function ways(ctx: BuildContext): void {
  for (const side of [1, -1]) {
    const into = side > 0 ? "east" : "west";
    recess(ctx, side);
    steps(
      ctx,
      { at: [-8 * side, -1, 8 * side], into },
      { count: 5, half: [0, 1], base: UPPER },
    );
    steps(
      ctx,
      { at: [-5 * side, UPPER - 1, 5 * side], into },
      { count: 5, half: [-1, 0], base: LOWER },
    );
  }
  parapet(ctx, [-9, 0, -9, 9, 0, 9], (x, z) => far(x, z) < 9 || head(x, z));
  for (const side of [1, -1]) ctx.set(-9 * side, 0, 9 * side, ctx.AIR);
  parapet(
    ctx,
    [-6, UPPER, -6, 6, UPPER, 6],
    (x, z) =>
      far(x, z) < 6 ||
      (Math.abs(x) === 6 && [4, 5].includes(-z * Math.sign(x))),
  );
  // A causeway over the pool joins the two halves of the floor.
  ctx.fill({ x: -3, y: LOWER - 1, z: 0, w: 7, h: 1, d: 1 }, TRIM);
}

/** A store's floor, walls, and the ledge above that is its ceiling. */
function lining(y: number, floor: Material, wall: Material): Material {
  if (y === UPPER - 1) return PALE;
  return y < LOWER ? floor : wall;
}

/** The money changers' vault, west, and the cold store, north. */
function stores(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-12, LOWER - 1, -3, -7, UPPER - 1, 3])) {
    const inner = x > -12 && Math.abs(z) < 3 && y >= LOWER && y < UPPER - 1;
    ctx.set(
      x,
      y,
      z,
      inner ? ctx.AIR : lining(y, "polished_blackstone_bricks", wall),
    );
  }
  for (const [x, y, z] of cellsIn([-4, LOWER - 1, -12, 4, UPPER - 1, -7])) {
    const inner = z > -12 && Math.abs(x) < 4 && y >= LOWER && y < UPPER - 1;
    ctx.set(
      x,
      y,
      z,
      inner ? ctx.AIR : lining(y, "stone_bricks", "stone_bricks"),
    );
  }
  archway(ctx, { at: [-6, LOWER, 0], into: "west" }, 2);
  archway(ctx, { at: [0, LOWER, -6], into: "north" }, 2);
  for (const [x, y, z, block] of [
    [-11, 0, -2, "chest[facing=east,type=single]"],
    [-11, 0, 2, "honeycomb_block"],
    [-11, 1, 2, "waxed_copper_bulb"],
    [-10, 0, 2, "yellow_glazed_terracotta[facing=north]"],
    [-9, 0, 0, "dark_oak_planks"],
    [-9, 0, 1, "dark_oak_planks"],
    [-9, 1, 1, "candle[candles=2]"],
    [-10, 0, 0, "dark_oak_stairs[facing=west]"],
    [-11, 0, 0, "bookshelf"],
    [-11, 1, 0, "bookshelf"],
    [-3, 0, -11, "barrel[facing=up]"],
    [-3, 1, -11, "barrel[facing=up]"],
    [-2, 0, -11, "barrel[facing=up]"],
    [-3, 0, -9, "packed_ice"],
    [-3, 0, -10, "packed_ice"],
    [3, 0, -11, "decorated_pot[facing=south]"],
    [3, 0, -10, "decorated_pot[facing=west]"],
    [3, 0, -9, "melon"],
    [2, 0, -11, "hay_block"],
  ] as const)
    ctx.set(x, LOWER + y, z, block);
  lantern(ctx, [-10, UPPER - 2, 0], true);
  lantern(ctx, [0, UPPER - 2, -10], true);
}

/** One side of the screen: how high it is, where its arch springs, its middle. */
const bay = (x: number): { top: number; spring: number; half: number } =>
  Math.abs(x) < 4
    ? { top: 8, spring: 4, half: Math.abs(x) }
    : { top: 6, spring: 2, half: Math.abs(Math.abs(x) - 8) };

/** A tall screen of arches at the back, broken off at one end. */
function screen(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-12, 0, -12, 12, 8, -11])) {
    const { top, spring, half } = bay(x);
    const rough = ctx.noise(x, 0, { scale: 2, salt: 6 }) * 2;
    const lost = Math.max(0, Math.round((x - 4) * 0.9 + rough));
    const open = Math.hypot(half, Math.max(0, y - spring)) < 2.5;
    if (open) continue;
    if (y > top - lost) continue;
    ctx.set(x, y, z, y === top || half > 2 ? TRIM : wall);
  }
  for (const x of [-12, -4, 4])
    ctx.fill({ x, y: 0, z: -13, w: 1, h: 5, d: 1 }, TRIM);
}

/** Little copper-roofed shelters on the front corners. */
function shelter(ctx: BuildContext, cx: number): void {
  for (const [x, , z] of cellsIn([cx - 1, 0, 10, cx + 1, 0, 12])) {
    ctx.set(x, -1, z, TRIM);
    const post = x !== cx && z !== 11;
    if (post) ctx.fill({ x, y: 0, z, w: 1, h: 3, d: 1 }, "sandstone_wall");
    ctx.set(x, 3, z, TRIM);
  }
  dome(ctx, [cx, 4, 11], { r: 2, rise: 2.4 }, cutCopper("waxed_oxidized"));
  ctx.fill(
    { x: cx, y: 4, z: 11, w: 1, h: 2, d: 1 },
    "waxed_oxidized_cut_copper",
  );
  lantern(ctx, [cx, 2, 11], true);
}

export function stepwell(ctx: BuildContext): void {
  pit(ctx);
  stores(ctx);
  const at = (x: number, z: number): [number, number, number] => [x, UPPER, z];
  stall(ctx, { at: at(-9, -4), into: "west" }, "rugs");
  stall(ctx, { at: at(-9, 1), into: "west" }, "pots");
  stall(ctx, { at: at(9, -1), into: "east" }, "spices");
  stall(ctx, { at: at(1, 9), into: "south" }, "fruit");
  stall(ctx, { at: at(-1, -9), into: "north" }, "maps");
  stall(ctx, { at: at(-6, -9), into: "north" }, "copper");
  shut(ctx, { at: at(6, 9), into: "south" });
  ways(ctx);
  screen(ctx);
  shelter(ctx, -11);
  shelter(ctx, 11);
  porthole(ctx, [0, 7, -11], "front");
  // One corner has slid in.
  drift(ctx, [8, UPPER, 8], { r: 3.9, h: 4.5 });
  lantern(ctx, [5, LOWER, 2], false);
  lantern(ctx, [-5, LOWER, -2], false);
  const skin = rock(ctx);
  for (const [x, , z] of cellsIn([-12, 0, -12, 12, 0, 12])) {
    const high =
      (x + 2) / 7 +
      ctx.noise(x, z, { scale: 5, salt: 5 }) * 2 -
      (far(x, z) - 9) * 0.5;
    // No sand lies on the way to either stairhead.
    const way = Math.abs(x) > 8 && Math.abs(z + 8.5 * Math.sign(x)) < 2;
    bank(ctx, [x, z], !way && far(x, z) > 9 ? Math.min(3, high) : 0, skin);
  }
}
