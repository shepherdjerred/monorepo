/** Wild comb: seven six-sided towers grown together, each cell a room. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  mastLadder,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { GLOW, HONEY, nest, plate, vat, WAX } from "./wax.ts";

type Tower = { x: number; z: number; h: number; wall: string };
const TOWERS: readonly Tower[] = [
  { x: 0, z: 0, h: 19, wall: WAX },
  { x: 0, z: 5, h: 5, wall: "yellow_terracotta" },
  { x: 5, z: 3, h: 9, wall: WAX },
  { x: 5, z: -3, h: 14, wall: "yellow_terracotta" },
  { x: 0, z: -5, h: 11, wall: "orange_terracotta" },
  { x: -5, z: -3, h: 7, wall: "yellow_terracotta" },
  { x: -5, z: 3, h: 12, wall: "orange_terracotta" },
];
const NEAR = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** How far from a tower's middle, measured six-sided. */
const hex = (t: Tower, x: number, z: number): number => {
  const [dx, dz] = [Math.abs(x - t.x), Math.abs(z - t.z)];
  return Math.max(dz, dx * 0.87 + dz * 0.5);
};

/** The tower a column belongs to, or -1 outside them all. */
function owner(x: number, z: number): number {
  let best = -1;
  let least = 3.1;
  for (const [i, tower] of TOWERS.entries()) {
    const d = hex(tower, x, z);
    if (d < least - 0.01) [best, least] = [i, d];
  }
  return best;
}

/** Comb is built up in lifts, and each lift ends in a paler course. */
function course(tower: Tower, y: number): string {
  if ((tower.h - 1 - y) % 5 !== 0) return tower.wall;
  return tower.wall === WAX ? "yellow_terracotta" : WAX;
}

/** One column of a tower: wall, or room with a roof of capped honey. */
function column(ctx: BuildContext, x: number, z: number, i: number): void {
  const tower = TOWERS[i];
  if (tower === undefined) return;
  const around = NEAR.map(([dx, dz]) => owner(x + dx, z + dz));
  // The tower with the lower number keeps the wall it shares, and a taller
  // tower closes itself above the roof of a shorter one.
  const wallAt = (y: number): boolean =>
    around.some(
      (other) =>
        other !== i && (other < 0 || other > i || y >= (TOWERS[other]?.h ?? 0)),
    );
  ctx.set(x, -1, z, i === 0 ? WAX : "stripped_birch_log[axis=y]");
  for (let y = 0; y < tower.h; y += 1)
    ctx.set(x, y, z, wallAt(y) ? course(tower, y) : ctx.AIR);
  if (!wallAt(0)) {
    ctx.set(x, tower.h - 2, z, GLOW);
    ctx.set(x, tower.h - 1, z, HONEY);
  }
}

function openings(ctx: BuildContext): void {
  // Doors between cells; the front one is the way in.
  const ways = [
    [0, 8, "z"],
    [0, 2, "z"],
    [0, 3, "z"],
    [3, 1, "x"],
    [2, 1, "x"],
    [-3, -1, "x"],
    [-2, -1, "x"],
    [0, -2, "z"],
    [0, -3, "z"],
  ] as const;
  for (const x of [-1, 0, 1]) {
    ctx.fill({ x, y: 0, z: 8, w: 1, h: 3, d: 1 }, WAX);
    ctx.set(x, 3, 8, HONEY);
  }
  for (const [x, z] of ways)
    ctx.fill({ x, y: 0, z, w: 1, h: 2, d: 1 }, ctx.AIR);
  // Cells of the outer walls that still hold honey, lit from within.
  for (const [x, , z] of cellsIn([-9, 0, -9, 9, 0, 9])) {
    const i = owner(x, z);
    const tower = TOWERS[i];
    if (tower === undefined) continue;
    const outer = NEAR.some(([dx, dz]) => owner(x + dx, z + dz) < 0);
    for (let y = 3; y < tower.h - 2; y += 1)
      if (
        outer &&
        (y + Math.abs(x)) % 4 === 0 &&
        ctx.noise(x * 5 + y * 3, z * 5, { scale: 2 }) > 0.42
      )
        ctx.set(x, y, z, HONEY);
  }
  porthole(ctx, [0, 8, 2], "front", HONEY);
}

function hall(ctx: BuildContext): void {
  for (const y of [6, 12])
    for (const [x, , z] of cellsIn([-2, 0, -2, 2, 0, 2]))
      if (ctx.get(x, y, z) === "minecraft:air")
        ctx.set(
          x,
          y,
          z,
          y === 6 ? "stripped_birch_log[axis=x]" : "birch_planks",
        );
  mastLadder(ctx, { x: 1, z: 0, top: 6, bottom: 0 }, "stripped_spruce_log");
  mastLadder(ctx, { x: -1, z: 0, top: 12, bottom: 7 }, "stripped_spruce_log");
  lantern(ctx, [0, 5, 1], true);
  // Middle floor: where someone lived on honey. Top floor: a chest and a view.
  ctx.set(1, 7, 1, "spruce_stairs[facing=east]");
  ctx.set(1, 7, -1, "crafting_table");
  lantern(ctx, [0, 11, 1], true);
  ctx.set(1, 13, -1, "chest[facing=south,type=single]");
  nest(ctx, [1, 14, 0], "left");
  nest(ctx, [1, 13, 0], "left");
  for (const y of [14, 15]) {
    ctx.set(0, y, 2, HONEY);
    ctx.set(0, y, -2, HONEY);
  }
}

function cells(ctx: BuildContext): void {
  // Right: the nursery. Left: the store. Back: the vat.
  for (const y of [0, 1]) {
    nest(ctx, [6, y, 3], "left");
    nest(ctx, [5, y, 4], "back");
  }
  plate(ctx, { x: -6, y: 0, z: -3, w: 1, h: 2, d: 2 });
  ctx.set(-5, 0, -4, "barrel[facing=up]");
  ctx.set(-4, 0, -4, "barrel[facing=up]");
  vat(ctx, [0, 0, -6]);
  for (const [x, z] of [
    [5, 2],
    [-5, -2],
  ] as const)
    ctx.set(x, -1, z, GLOW);
}

export function combHive(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-9, 0, -9, 9, 0, 9]))
    column(ctx, x, z, owner(x, z));
  openings(ctx);
  hall(ctx);
  cells(ctx);
  // Shed wax and two young cells in front.
  for (const [x, h, z] of [
    [-7, 1, 7],
    [-6, 2, 8],
    [7, 1, 8],
  ] as const) {
    ctx.fill({ x, y: 0, z, w: 1, h, d: 1 }, WAX);
    ctx.set(x + 1, -1, z, WAX);
    ctx.set(x + 1, 0, z, "waxed_cut_copper_slab[type=bottom]");
  }
}
