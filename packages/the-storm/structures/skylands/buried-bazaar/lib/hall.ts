/** The weighing hall: a dome on the sand, stalls below it, a cistern below them. */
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
  bank,
  brick,
  DARK,
  dig,
  drift,
  PALE,
  parapet,
  rock,
  steps,
  TRIM,
} from "./stone.ts";

const FLOOR = -8;
/** An eight-sided plan, `half` blocks from the middle to a side. */
const plan = (x: number, z: number, half: number): boolean =>
  Math.max(Math.abs(x), Math.abs(z)) <= half &&
  Math.abs(x) + Math.abs(z) <= half * 1.75;

const tile = (x: number, z: number): string =>
  (x + z) % 4 === 0 || (x - z) % 4 === 0 ? "orange_terracotta" : PALE;

function shell(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-9, FLOOR - 1, -9, 9, 2, 9])) {
    if (!plan(x, z, 9)) continue;
    const course = y === 2 || y === -3 ? TRIM : wall;
    const floor = y < FLOOR ? tile(x, z) : ctx.AIR;
    const inner = (y >= -1 || z < 6) && plan(x, z, 8);
    ctx.set(x, y, z, inner ? floor : course);
  }
  for (const [x, , z] of cellsIn([-9, 0, -9, 9, 0, 9])) {
    if (!plan(x, z, 9)) continue;
    // The corners the round dome leaves open.
    if (Math.hypot(x, z) > 8) ctx.set(x, 3, z, TRIM);
  }
}

/** The gallery, and the well in its middle. */
function gallery(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-8, 0, -8, 8, 0, 8])) {
    const out = Math.max(Math.abs(x), Math.abs(z));
    if (out > 5 && plan(x, z, 8)) ctx.set(x, -1, z, out === 6 ? TRIM : PALE);
  }
  parapet(
    ctx,
    [-6, 0, -6, 6, 0, 6],
    (x, z) =>
      Math.max(Math.abs(x), Math.abs(z)) < 6 ||
      (x === -6 && (z === 4 || z === 5)),
  );
}

function roof(ctx: BuildContext): void {
  dome(ctx, [0, 3, 0], { r: 9.6, rise: 5.9 }, cutCopper("waxed_oxidized"));
  // Ribs of brighter copper, and the hole the sand comes in by.
  for (const [x, y, z] of cellsIn([-10, 3, -10, 10, 8, 10])) {
    const here = ctx.get(x, y, z);
    if (here === ctx.KEEP || here === ctx.AIR) continue;
    const broken =
      Math.hypot(x - 3, (y - 7) * 0.8, z + 4) <
      3.4 + ctx.noise(x, z, { scale: 2, salt: 3 });
    if (broken) ctx.set(x, y, z, ctx.AIR);
    else if ((x === 0 || z === 0) && here.endsWith("copper"))
      ctx.set(x, y, z, "waxed_weathered_cut_copper");
  }
  for (const side of [-1, 1]) {
    porthole(ctx, [side * 9, 1, 0], side < 0 ? "left" : "right");
    for (const z of [-4, 4])
      ctx.fill({ x: side * 9, y: 0, z, w: 1, h: 2, d: 1 }, "waxed_copper_bars");
  }
}

function porch(ctx: BuildContext): void {
  const wall = brick(ctx);
  for (const [x, y, z] of cellsIn([-3, -1, 9, 3, 5, 12])) {
    const gate = Math.abs(x) < 2 && y >= 0 && y < 4 && !(y === 3 && x !== 0);
    const edge = Math.abs(x) === 3 || y === 5;
    const face = edge || z === 12 ? TRIM : wall;
    ctx.set(x, y, z, gate ? ctx.AIR : face);
  }
  for (const [x, facing] of [
    [-1, "west"],
    [1, "east"],
  ] as const)
    for (const z of [9, 12])
      ctx.set(x, 3, z, `sandstone_stairs[facing=${facing},half=top]`);
  lantern(ctx, [0, 3, 10], true);
  for (const x of [-3, -1, 1, 3]) ctx.set(x, 6, 12, TRIM);
}

/** The great scales everything was weighed on, still out of balance. */
function scales(ctx: BuildContext): void {
  beam(ctx, [-6, -1, 0], [6, -1, 0], DARK);
  ctx.set(-6, -1, 0, TRIM);
  ctx.set(6, -1, 0, TRIM);
  ctx.set(0, -2, 0, "waxed_copper_block");
  beam(ctx, [-3, -3, 0], [3, -3, 0], "waxed_copper_block");
  for (const [x, low] of [
    [-3, -7],
    [3, -6],
  ] as const) {
    beam(ctx, [x, -4, 0], [x, low + 1, 0], "waxed_copper_chain");
    for (const [dx, , dz] of cellsIn([-1, 0, -1, 1, 0, 1]))
      ctx.set(x + dx, low, dz, "waxed_cut_copper_slab[type=top]");
  }
  ctx.set(-4, -6, 0, "honeycomb_block");
  ctx.set(-2, -6, 0, "yellow_glazed_terracotta[facing=north]");
  for (const z of [-1, 1]) lantern(ctx, [-3 + z, -6, z], false);
}

function stairs(ctx: BuildContext): void {
  // Down from the gallery along the front wall, with a parapet on the open side.
  for (let i = 0; i < 8; i += 1) {
    const top = -1 - i;
    ctx.fill(
      { x: -5 + i, y: FLOOR, z: 3, w: 1, h: top - FLOOR + 1, d: 1 },
      PALE,
    );
    ctx.set(-5 + i, top + 1, 3, "sandstone_wall");
  }
  steps(
    ctx,
    { at: [-5, -1, 4], into: "east" },
    { count: 8, half: [0, 1], base: FLOOR },
  );
  // Through under the top of it, and down again to the water.
  dig(ctx, [-4, FLOOR, 3, -3, FLOOR + 2, 7]);
  for (const [x, , z] of cellsIn([-4, 0, 3, -3, 0, 7]))
    ctx.set(x, FLOOR - 1, z, PALE);
  steps(
    ctx,
    { at: [-2, FLOOR - 1, 6], into: "east" },
    { count: 6, half: [0, 1], base: -15 },
  );
  dig(ctx, [4, -14, 5, 5, -12, 7]);
  lantern(ctx, [-4, FLOOR, 7], false);
  lantern(ctx, [5, -14, 7], false);
}

/** Cool, low and wet: where the market kept its water and what must not spoil. */
function cistern(ctx: BuildContext): void {
  dig(ctx, [-8, -14, -7, 8, -11, 4]);
  for (const [x, , z] of cellsIn([-8, 0, -7, 8, 0, 4])) {
    const pool = Math.abs(x) < 6 && z > -6 && z < 3;
    ctx.set(x, -15, z, pool ? "water[level=0]" : "stone_bricks");
    ctx.set(x, -16, z, pool ? "dark_prismarine" : "stone_bricks");
    ctx.set(x, -10, z, "stone_bricks");
  }
  for (const x of [-4, 0, 4])
    for (const z of [-4, 1]) {
      ctx.fill({ x, y: -15, z, w: 1, h: 5, d: 1 }, "stone_bricks");
      for (const [dx, dz, facing] of [
        [1, 0, "west"],
        [-1, 0, "east"],
        [0, 1, "north"],
        [0, -1, "south"],
      ] as const)
        ctx.set(
          x + dx,
          -11,
          z + dz,
          `stone_brick_stairs[facing=${facing},half=top]`,
        );
    }
  for (const z of [-5, -3, -1, 1]) {
    ctx.set(-8, -14, z, "barrel[facing=up]");
    ctx.set(8, -14, z, "decorated_pot[facing=west]");
  }
  ctx.set(-8, -13, -3, "barrel[facing=east]");
  ctx.set(-8, -14, -7, "chest[facing=east,type=single]");
  ctx.set(-7, -14, -7, "barrel[facing=up]");
  ctx.set(8, -14, 3, "cauldron");
  for (const x of [-7, 7]) lantern(ctx, [x, -11, -2], true);
}

export function domedHall(ctx: BuildContext): void {
  shell(ctx);
  gallery(ctx);
  roof(ctx);
  porch(ctx);
  cistern(ctx);
  stairs(ctx);
  dig(ctx, [-1, 0, 8, 1, 2, 9]);
  for (const z of [-2, 2]) {
    stall(
      ctx,
      { at: [-9, FLOOR, z - 1], into: "west" },
      z < 0 ? "rugs" : "spices",
    );
    stall(
      ctx,
      { at: [9, FLOOR, z - 1], into: "east" },
      z < 0 ? "maps" : "copper",
    );
    stall(ctx, { at: [z, FLOOR, -9], into: "north" }, z < 0 ? "pots" : "fruit");
  }
  scales(ctx);
  drift(ctx, [4, FLOOR, -5], { r: 3.6, h: 3.5 });
  drift(ctx, [6, 0, -6], { r: 3, h: 2 });
  drum(ctx);
}

/** Sand against the outside of the drum, deepest at the back. */
function drum(ctx: BuildContext): void {
  const skin = rock(ctx);
  for (const [x, , z] of cellsIn([-12, 0, -12, 12, 0, 12])) {
    if (ctx.get(x, 0, z) !== ctx.KEEP) continue;
    const out =
      Math.max(Math.abs(x), Math.abs(z), (Math.abs(x) + Math.abs(z)) / 1.75) -
      9;
    const clear = Math.abs(z) < 6 && z > -6 ? 1.6 : 0;
    const high = Math.min(
      3,
      2.2 -
        z / 5 +
        ctx.noise(x, z, { scale: 5, salt: 5 }) * 1.6 -
        out * 0.9 -
        clear,
    );
    bank(ctx, [x, z], high, skin);
  }
}
