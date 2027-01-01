/** The palm house: a glass dome on a ring wall, round a pool gone green. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  dome,
  door,
  prune,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  cutCopper,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BASE,
  bed,
  breakGlass,
  clump,
  GLASS,
  mossFloor,
  RIB,
  sprouts,
  vines,
} from "./jungle.ts";

const R = 9;
const WALL = 4;

/** True on one of the twelve ribs that run up the wall and the dome. */
function onRib(x: number, z: number): boolean {
  const turn = (Math.atan2(z, x) * 6) / Math.PI;
  const off = Math.abs(turn - Math.round(turn));
  return off * (Math.PI / 6) * Math.hypot(x, z) < 0.55;
}

function drum(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-R, 0, -R, R, WALL, R])) {
    const r = Math.hypot(x, z);
    if (r >= R + 0.3) continue;
    const skin =
      Math.max(
        Math.hypot(Math.abs(x) + 1, z),
        Math.hypot(x, Math.abs(z) + 1),
      ) >=
      R + 0.3;
    if (!skin) {
      ctx.set(x, y, z, ctx.AIR);
      continue;
    }
    const pane = y === WALL || onRib(x, z) ? RIB : GLASS;
    ctx.set(x, y, z, y < 1 ? BASE : pane);
  }
}

const RISE = 7.4;
const REACH = R + 0.3;
const depth = (x: number, y: number, z: number): number =>
  Math.hypot(x, z, ((y - WALL) * REACH) / RISE);

function glassDome(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-R, WALL + 1, -R, R, 12, R])) {
    if (depth(x, y, z) >= REACH) continue;
    const skin =
      Math.max(
        depth(Math.abs(x) + 1, y, z),
        depth(x, y + 1, z),
        depth(x, y, Math.abs(z) + 1),
      ) >= REACH;
    // The ribs are thicker than the glass, so that they hold without it.
    const deep = depth(Math.abs(x) + 1, y + 1, Math.abs(z) + 1) >= REACH;
    const rib = onRib(x, z);
    const pane = rib || Math.hypot(x, z) < 1.5 ? RIB : GLASS;
    ctx.set(x, y, z, skin || (deep && rib) ? pane : ctx.AIR);
  }
}

function cupola(ctx: BuildContext): void {
  // The little lantern on top, where the warm air got out.
  for (const [x, z] of [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const)
    ctx.set(x, 12, z, "waxed_oxidized_copper_bars");
  ctx.set(0, 12, 0, "waxed_copper_bulb[lit=true]");
  dome(
    ctx,
    [0, 13, 0],
    { r: 2.2, rise: 2, power: 1 },
    cutCopper("waxed_oxidized"),
  );
}

function entrance(ctx: BuildContext): void {
  // A stone porch carries the porthole over the door.
  ctx.fill({ x: -2, y: 0, z: R - 1, w: 5, h: 6, d: 2 }, BASE);
  ctx.fill({ x: 0, y: 0, z: R - 1, w: 1, h: 2, d: 2 }, ctx.AIR);
  door(ctx, [0, 0, R], "front", "waxed_oxidized_copper_door");
  porthole(ctx, [0, 4, R], "front");
  ctx.set(0, 4, R - 1, "waxed_copper_bulb[lit=true]");
  ctx.fill(
    { x: -3, y: 6, z: R - 1, w: 7, h: 1, d: 3 },
    `${RIB}_slab[type=bottom]`,
  );
}

function pool(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-4, 0, -4, 4, 0, 4])) {
    const r = Math.hypot(x, z);
    if (r < 3.3) {
      ctx.set(x, -3, z, "mossy_cobblestone");
      ctx.set(x, -2, z, "moss_block");
      ctx.set(x, -1, z, "water");
      if (ctx.noise(x * 6, z * 6, { scale: 2 }) > 0.55)
        ctx.set(x, 0, z, "lily_pad");
    } else if (r < 4.3) ctx.set(x, 0, z, "mossy_stone_brick_slab[type=bottom]");
  }
  // A dry fountain in the middle, with a clay pot left on it.
  beam(ctx, [0, -1, 0], [0, 1, 0], BASE);
  ctx.set(0, 2, 0, "decorated_pot");
}

/** A palm: a leaning trunk, and fronds that droop at the ends. */
function palm(
  ctx: BuildContext,
  foot: readonly [number, number],
  top: readonly [number, number, number],
): void {
  const [x, y, z] = top;
  beam(ctx, [foot[0], -1, foot[1]], top, "jungle_wood");
  const leaf = "jungle_leaves[persistent=true]";
  ctx.set(x, y + 1, z, leaf);
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const)
    for (let i = 1; i <= 4; i += 1) {
      const level = i < 3 ? y + 1 : y;
      ctx.set(x + dx * i, level, z + dz * i, leaf);
      if (i === 3) ctx.set(x + dx * i, y + 1, z + dz * i, leaf);
      if (i < 3) ctx.set(x + (dx + dz) * i, y, z + (dz - dx) * i, leaf);
      if (i === 1) ctx.set(x + dx + dz, y + 1, z + dz - dx, leaf);
    }
}

export function palmHouse(ctx: BuildContext): void {
  const all = [-R, 0, -R, R, 0, R] as const;
  for (const [x, , z] of cellsIn(all))
    if (Math.hypot(x, z) < R + 0.3)
      mossFloor(ctx, [x, 0, z, x, 0, z], "polished_andesite");
  drum(ctx);
  glassDome(ctx);
  cupola(ctx);
  entrance(ctx);
  pool(ctx);
  for (const [x, z] of [
    [-7, -2],
    [6, -2],
    [-2, -7],
  ] as const)
    bed(ctx, { x, z, w: x === -2 ? 5 : 2, d: x === -2 ? 2 : 5 }, [
      "fern",
      "azalea",
      "pink_tulip",
      "flowering_azalea",
    ]);
  breakGlass(ctx, [-R, 1, -R, R, 12, R], [5, 9, -4], 5.5);
  palm(ctx, [4, -5], [5, 12, -4]);
  palm(ctx, [-5, 2], [-4, 7, 1]);
  clump(ctx, [8, 2, -5], [2.6, 3], true);
  ctx.fill({ x: 8, y: 0, z: -5, w: 1, h: 2, d: 1 }, "jungle_wood");
  ctx.set(-5, 0, 5, "barrel[facing=up]");
  ctx.set(-5, 1, 5, "potted_fern");
  ctx.set(5, 0, 5, "spruce_stairs[facing=east]");
  ctx.set(6, 0, 4, "composter[level=3]");
  lantern(ctx, [-4, 0, -4], false);
  prune(ctx, [-11, 0, -11, 11, 16, 11]);
  sprouts(ctx, all);
  vines(ctx, [-10, 1, -10, 10, 11, 10], 0.44);
}
