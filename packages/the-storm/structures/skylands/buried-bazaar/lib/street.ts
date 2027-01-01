/** The covered street: a long vault with stalls, a warehouse and a tea room. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { dome } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  cutCopper,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { stall } from "./stalls.ts";
import {
  archway,
  bank,
  brick,
  DARK,
  drift,
  PALE,
  rock,
  steps,
  TRIM,
} from "./stone.ts";

const FLOOR = -8;
const RIBS = new Set([-11, -7, -3, 1, 5]);

/** The vault is half a circle on walls three and a half blocks from the middle. */
function vault(ctx: BuildContext): void {
  const wall = brick(ctx);
  const copper = "waxed_oxidized_cut_copper";
  for (const [x, y, z] of cellsIn([-5, FLOOR - 1, -12, 5, 5, 8])) {
    const r = Math.hypot(x, Math.max(0, y));
    const rib = RIBS.has(z);
    const [inner, outer] = span(rib, y);
    if (r >= outer) continue;
    const skin = y > 0 && z > -12 ? copper : wall;
    const hollow = r < inner && z > -12;
    const shell = rib ? TRIM : skin;
    ctx.set(x, y, z, hollow ? within(x, y, z) : shell);
  }
}
const span = (rib: boolean, y: number): readonly [number, number] => {
  if (!rib) return [3.6, 4.6];
  return [2.9, y > 0 ? 5.4 : 4.6];
};
const within = (x: number, y: number, z: number): string =>
  y < FLOOR ? paving(x, z) : "air";
const paving = (x: number, z: number): string =>
  Math.abs(x) === 3 || z % 4 === 0 ? TRIM : "terracotta";

/** Where the vault fell in, and the heap under it. */
function breach(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-5, 0, -11, 5, 5, -3])) {
    const near = Math.hypot(x - 2, (y - 4) * 0.8, z + 8);
    if (
      near < 3 + ctx.noise(x + y, z, { scale: 2, salt: 4 }) &&
      ctx.get(x, y, z) !== ctx.KEEP
    )
      ctx.set(x, y, z, ctx.AIR);
  }
  drift(ctx, [1, FLOOR, -9], { r: 3.4, h: 3.4 });
}

/** The gate tower; the street's stair begins under it. */
function gate(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-5, -1, 8, 5, 5, 12])) {
    const inside = Math.abs(x) < 4 && z < 12 && z > 8;
    const way = Math.hypot(x, Math.max(0, y - 1)) < 2.6;
    const corner = Math.abs(x) === 5 || y === 5;
    const face = corner ? TRIM : wall;
    const hollow = y >= 0 && y < 5 && (inside || way);
    ctx.set(x, y, z, hollow ? ctx.AIR : face);
  }
  dome(ctx, [0, 6, 10], { r: 2.9, rise: 2.9 }, cutCopper("waxed_oxidized"));
  ctx.fill(
    { x: -1, y: 6, z: 9, w: 3, h: 1, d: 3 },
    "waxed_oxidized_cut_copper",
  );
  for (const x of [-5, -3, 3, 5])
    for (const z of [8, 12]) ctx.set(x, 6, z, TRIM);
  porthole(ctx, [-5, 2, 10], "left");
  porthole(ctx, [5, 2, 10], "right");
  lantern(ctx, [-3, 0, 11], false);
  lantern(ctx, [3, 0, 11], false);
  for (const x of [-3, 3])
    ctx.set(x, 0, 10, `dark_oak_stairs[facing=${x < 0 ? "west" : "east"}]`);
}

/** Cloth strung across the street, the way markets keep the sun out. */
function awnings(ctx: BuildContext): void {
  for (const [z, colour] of [
    [-5, "orange_wool"],
    [-1, "cyan_wool"],
    [3, "red_wool"],
  ] as const)
    for (const [x, , dz] of cellsIn([-3, 0, 0, 3, 0, 1])) {
      const cloth = x % 2 === 0 ? colour : "white_wool";
      ctx.set(x, Math.abs(x) < 2 ? -2 : -1, z + dz, cloth);
      // The fold where it starts to sag.
      if (Math.abs(x) === 2) ctx.set(x, -2, z + dz, colour);
    }
}

/** West: bales and jars, stacked and never collected. */
function warehouse(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-13, FLOOR - 1, -12, -7, -2, 3])) {
    const inner = x > -13 && x < -8 && z > -12 && z < 3 && y >= FLOOR && y < -3;
    const shell = y === FLOOR - 1 ? "packed_mud" : wall;
    if (x < -7) ctx.set(x, y, z, inner ? ctx.AIR : shell);
  }
  for (const z of [-9, -5, -1]) {
    beam(ctx, [-12, -4, z], [-9, -4, z], DARK);
    ctx.fill({ x: -12, y: FLOOR, z, w: 1, h: 4, d: 1 }, DARK);
  }
  for (const [x, y, z, block] of [
    [-12, 0, -8, "hay_block"],
    [-12, 1, -8, "hay_block"],
    [-12, 0, -7, "hay_block"],
    [-12, 0, -11, "barrel[facing=up]"],
    [-11, 0, -11, "barrel[facing=up]"],
    [-11, 1, -11, "barrel[facing=south]"],
    [-12, 1, -11, "barrel[facing=up]"],
    [-10, 0, -11, "chest[facing=south,type=single]"],
    [-12, 0, -3, "white_wool"],
    [-12, 0, -2, "orange_wool"],
    [-12, 1, -3, "red_wool"],
    [-12, 0, 1, "decorated_pot[facing=east]"],
    [-12, 0, 2, "decorated_pot[facing=east]"],
    [-11, 0, 2, "decorated_pot[facing=north]"],
    [-9, 0, 2, "crafting_table"],
  ] as const)
    ctx.set(x, FLOOR + y, z, block);
  lantern(ctx, [-10, -5, -9], true);
  lantern(ctx, [-10, -5, -1], true);
}

/** East: cushions round a brazier, under a little dome that shows outside. */
function teaRoom(ctx: BuildContext): void {
  const wall = PALE;
  for (const [x, y, z] of cellsIn([8, FLOOR - 1, -9, 13, -1, -1])) {
    const inner = x > 8 && x < 13 && z > -9 && z < -1 && y >= FLOOR && y < -1;
    const shell = y === FLOOR - 1 ? "dark_oak_planks" : wall;
    ctx.set(x, y, z, inner ? ctx.AIR : shell);
  }
  for (const [x, , z] of cellsIn([8, 0, -8, 12, 0, -2])) {
    if (Math.hypot(x - 10, z + 5) < 2.3) ctx.set(x, -1, z, ctx.AIR);
  }
  dome(ctx, [10, 0, -5], { r: 3.4, rise: 4.2 }, cutCopper("waxed_oxidized"));
  ctx.set(10, 4, -5, "lightning_rod[facing=up]");
  for (const [x, z, block] of [
    [12, -8, "red_wool"],
    [11, -8, "orange_carpet"],
    [12, -7, "orange_wool"],
    [12, -6, "red_wool"],
    [12, -4, "cyan_wool"],
    [12, -3, "orange_wool"],
    [12, -2, "red_wool"],
    [11, -2, "cyan_wool"],
    [10, -5, "waxed_copper_grate"],
    [9, -2, "cauldron"],
    [9, -8, "barrel[facing=up]"],
  ] as const)
    ctx.set(x, FLOOR, z, block);
  ctx.set(9, FLOOR + 1, -8, "flower_pot");
  lantern(ctx, [10, FLOOR + 1, -5], false);
}

export function street(ctx: BuildContext): void {
  warehouse(ctx);
  teaRoom(ctx);
  vault(ctx);
  gate(ctx);
  for (const [z, left, right] of [
    [-1, "spices", "copper"],
    [-9, "rugs", "pots"],
  ] as const) {
    stall(ctx, { at: [-4, FLOOR, z], into: "west" }, left);
    stall(ctx, { at: [4, FLOOR, z], into: "east" }, right);
  }
  archway(ctx, { at: [-4, FLOOR, -5], into: "west" }, 5);
  archway(ctx, { at: [4, FLOOR, -5], into: "east" }, 5);
  for (const [x, , z] of cellsIn([-8, 0, -6, 8, 0, -4]))
    if (Math.abs(x) > 3) ctx.set(x, FLOOR - 1, z, TRIM);
  steps(
    ctx,
    { at: [0, -1, 9], into: "north" },
    { count: 8, half: [-3, 3], base: FLOOR },
  );
  awnings(ctx);
  breach(ctx);
  banks(ctx);
}

/** Sand banked against the vault, so that only its back shows. */
function banks(ctx: BuildContext): void {
  const skin = rock(ctx);
  for (const [x, , z] of cellsIn([-12, 0, -12, 12, 0, 8])) {
    const high =
      2.6 -
      Math.abs(Math.abs(x) - 5) * 0.7 -
      (z + 12) / 9 +
      ctx.noise(x, z, { scale: 5, salt: 5 }) * 1.6;
    bank(ctx, [x, z], high, skin);
  }
}
