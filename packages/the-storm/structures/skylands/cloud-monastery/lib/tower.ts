/** The bell tower: one white shaft, a stair round an open well, and the great bell. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BEAM,
  BLUE,
  inPlan,
  PALE,
  plaster,
  spire,
  stow,
  walls,
  type Plan,
  type Spot,
} from "./look.ts";

export type Tower = {
  /** Left back corner; the shaft is nine blocks square. */
  x: number;
  z: number;
  base: number;
  /** Quarter turns of stair; each climbs three blocks. */
  turns: number;
  /** Height of the porthole in the front. */
  mark: number;
};

const SIDE = 9;
/** The stair starts at this side, so its first step is beside the door. */
const FIRST = 2;
/** Ways up by side: back wall, right, front, left. */
const RUNS: readonly Dir[] = ["right", "front", "left", "back"];
const CORNERS = [
  [1, 1],
  [6, 1],
  [6, 6],
  [1, 6],
] as const;

/** Cells of one side's run: the lane across it and the step along it. */
function runCell(
  side: number,
  lane: number,
  step: number,
): readonly [number, number] {
  const along = 3 + step;
  if (side === 0) return [along, 1 + lane];
  if (side === 1) return [6 + lane, along];
  if (side === 2) return [8 - along, 6 + lane];
  return [1 + lane, 8 - along];
}

const shaft = (t: Tower): Plan => ({
  x0: t.x,
  z0: t.z,
  x1: t.x + SIDE - 1,
  z1: t.z + SIDE - 1,
});

function stair(ctx: BuildContext, t: Tower): void {
  for (let k = 0; k < t.turns; k += 1) {
    const side = (k + FIRST) % 4;
    const y = t.base + k * 3;
    for (const [lane, , step] of cellsIn([0, 0, 0, 1, 0, 2])) {
      const [dx, dz] = runCell(side, lane, step);
      const ascend = RUNS[side] ?? "right";
      ctx.set(
        t.x + dx,
        y + step,
        t.z + dz,
        ctx.mat.stairs("spruce_stairs", { ascend }),
      );
      if (k > 0 || step > 0)
        ctx.set(
          t.x + dx,
          y + step - 1,
          t.z + dz,
          ctx.mat.stairs("spruce_stairs", {
            ascend: RUNS[(side + 2) % 4] ?? "left",
            half: "top",
          }),
        );
    }
    const [cx, cz] = CORNERS[(side + 1) % 4] ?? [1, 1];
    for (const [dx, , dz] of cellsIn([0, 0, 0, 1, 0, 1]))
      ctx.set(t.x + cx + dx, y + 2, t.z + cz + dz, "spruce_planks");
    slot(ctx, t, (side + 1) % 4, y + 3);
  }
}

/** A slot window at a landing, high enough to look out of. */
function slot(ctx: BuildContext, t: Tower, corner: number, y: number): void {
  const [cx, cz] = CORNERS[corner] ?? [1, 1];
  const left = cx === 1;
  const x = left ? t.x : t.x + SIDE - 1;
  const z = t.z + cz + (cz === 1 ? 0 : 1);
  ctx.fill({ x, y: y + 1, z, w: 1, h: 3, d: 1 }, "blue_stained_glass_pane");
  // None beside the porthole, and none cut off by the belfry.
  const nearMark = Math.abs(y + 2 - t.mark) < 4 && cz !== 1;
  if (nearMark || y + 4 > t.base + t.turns * 3) return;
  const across = t.z + (cz === 1 ? 0 : SIDE - 1);
  const beside = t.x + (left ? 2 : SIDE - 3);
  ctx.fill(
    { x: beside, y: y + 1, z: across, w: 1, h: 3, d: 1 },
    "blue_stained_glass_pane",
  );
}

/** The open well: a cage of copper bars, with the bell's long rope in it. */
function well(ctx: BuildContext, t: Tower, top: number): void {
  for (const [dx, y, dz] of cellsIn([3, t.base, 3, 5, top, 5])) {
    const middle = dx === 4 && dz === 4;
    if (!middle) ctx.set(t.x + dx, y, t.z + dz, "waxed_oxidized_copper_bars");
    else if (y > t.base + 1)
      ctx.set(t.x + dx, y, t.z + dz, "iron_chain[axis=y]");
  }
  for (let y = t.base + 4; y < top; y += 6)
    lantern(ctx, [t.x + 4, y, t.z + 4], true);
  ctx.set(t.x + 4, t.base, t.z + 4, "polished_andesite");
  ctx.set(t.x + 4, t.base + 1, t.z + 4, "blue_wool");
}

/** Ribs and string courses, so the long walls catch the sun. */
function dress(ctx: BuildContext, t: Tower, top: number): void {
  const white = plaster(ctx);
  const p = shaft(t);
  for (const [x, y, z] of cellsIn([
    p.x0 - 1,
    t.base,
    p.z0 - 1,
    p.x1 + 1,
    top,
    p.z1 + 1,
  ])) {
    const [dx, dz] = [x - t.x, z - t.z];
    const outX = dx === -1 || dx === SIDE;
    const outZ = dz === -1 || dz === SIDE;
    if (outX === outZ) continue;
    const along = outX ? dz : dx;
    const rib = along === 1 || along === SIDE - 2;
    const course = (y - t.base) % 13 === 12;
    if (rib || course) stow(ctx, [x, y, z], rib ? white : String(PALE.full));
  }
  for (let y = t.base + 12; y < top; y += 13) band(ctx, p, y);
}

/** Paints one course of the white walls blue. */
function band(ctx: BuildContext, p: Plan, y: number): void {
  for (const [x, , z] of cellsIn([p.x0, y, p.z0, p.x1, y, p.z1]))
    if (/calcite|concrete$/u.test(ctx.get(x, y, z))) ctx.set(x, y, z, BLUE);
}

/** Half width of the bell at each course, from its lip up. */
const BELL = [2.95, 2.5, 2.3, 2.2, 1.6] as const;

function belfry(ctx: BuildContext, t: Tower): void {
  const y = t.base + t.turns * 3;
  const p = shaft(t);
  const wide: Plan = { x0: p.x0 - 1, z0: p.z0 - 1, x1: p.x1 + 1, z1: p.z1 + 1 };
  walls(ctx, wide, [y, y + 9]);
  for (const [x, , z] of cellsIn([wide.x0, 0, wide.z0, wide.x1, 0, wide.z1]))
    if (!inPlan(p, x, z, -1)) ctx.set(x, y - 1, z, "polished_andesite");
  arches(ctx, wide, y);
  belfryFloor(ctx, t, y);
  bell(ctx, [t.x + 4, y, t.z + 4]);
  const [cx, cz] = [t.x + 4, t.z + 4];
  beam(ctx, [wide.x0 + 1, y + 9, cz], [wide.x1 - 1, y + 9, cz], BEAM);
  beam(ctx, [cx, y + 9, wide.z0 + 1], [cx, y + 9, wide.z1 - 1], BEAM);
  spire(ctx, wide, y + 10, 49 - (y + 10));
  for (const dx of [0, 8])
    for (const dz of [0, 8]) lantern(ctx, [t.x + dx, y, t.z + dz], false);
  // Across from the head of the stair.
  const [ax, az] = CORNERS[(t.turns + 1 + FIRST) % 4] ?? [1, 1];
  const [chestX, chestZ] = [t.x + (ax === 1 ? 0 : 8), t.z + (az === 1 ? 0 : 8)];
  const facing = ax === 1 ? "east" : "west";
  ctx.set(chestX, y, chestZ, `chest[facing=${facing},type=single]`);
}

/** Four tall arches, one to each wind, with a sill too high to walk over. */
function arches(ctx: BuildContext, wide: Plan, y: number): void {
  for (const [a, v] of cellsIn([2, 1, 0, 8, 7, 0])) {
    if (v === 7 && (a === 2 || a === 8)) continue;
    const block = v === 1 ? "deepslate_tile_slab[type=bottom]" : ctx.AIR;
    for (const at of [
      [wide.x0 + a, wide.z0],
      [wide.x0 + a, wide.z1],
      [wide.x0, wide.z0 + a],
      [wide.x1, wide.z0 + a],
    ] as const)
      ctx.set(at[0], y + v, at[1], block);
  }
}

/** The great bell over its floor at `y`, with its clapper and chain. */
function bell(ctx: BuildContext, [cx, y, cz]: Spot): void {
  for (const [v, r] of BELL.entries()) {
    const hollow = v < 4 ? r - 1 : 0;
    const copper = v === 1 ? "waxed_cut_copper" : "waxed_copper_block";
    for (const [dx, , dz] of cellsIn([-3, 0, -3, 3, 0, 3])) {
      const d = Math.hypot(dx, dz);
      if (d < r && d >= hollow) ctx.set(cx + dx, y + 3 + v, cz + dz, copper);
    }
  }
  for (const v of [2, 3, 4, 5, 6])
    ctx.set(
      cx,
      y + v,
      cz,
      v === 2 ? "waxed_copper_block" : "iron_chain[axis=y]",
    );
  ctx.set(cx, y + 8, cz, "waxed_copper_block");
}

const key = (dx: number, dz: number): string => [dx, dz].join(",");

/** The stairwell in the belfry floor: wherever a climber's head would touch it. */
function stairwell(last: number): ReadonlySet<string> {
  const hole = new Set<string>();
  const before = (last + 3) % 4;
  for (const lane of [0, 1]) {
    for (const step of [0, 1, 2]) hole.add(key(...runCell(last, lane, step)));
    hole.add(key(...runCell(before, lane, 2)));
  }
  const [cx, cz] = CORNERS[last] ?? [1, 1];
  for (const [dx, , dz] of cellsIn([0, 0, 0, 1, 0, 1]))
    hole.add(key(cx + dx, cz + dz));
  return hole;
}

/** Boards over the shaft, and a rail round the stairwell but for its head. */
function belfryFloor(ctx: BuildContext, t: Tower, y: number): void {
  const last = (t.turns - 1 + FIRST) % 4;
  const hole = stairwell(last);
  for (const [dx, , dz] of cellsIn([1, 0, 1, 7, 0, 7])) {
    if (hole.has(key(dx, dz))) continue;
    const joist = dx === 4 || dz === 4;
    ctx.set(
      t.x + dx,
      y - 1,
      t.z + dz,
      joist ? "dark_oak_planks" : "spruce_planks",
    );
  }
  // The rope comes up through the boards.
  ctx.set(t.x + 4, y - 1, t.z + 4, "waxed_copper_grate");
  const [ex, ez] = CORNERS[(last + 1) % 4] ?? [1, 1];
  for (const [dx, , dz] of cellsIn([0, 0, 0, 8, 0, 8])) {
    const head = dx >= ex && dx <= ex + 1 && dz >= ez && dz <= ez + 1;
    if (!head && besideWell(hole, dx, dz))
      stow(ctx, [t.x + dx, y, t.z + dz], "spruce_fence");
  }
}

function besideWell(
  hole: ReadonlySet<string>,
  dx: number,
  dz: number,
): boolean {
  if (hole.has(key(dx, dz))) return false;
  return [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ].some(([a = 0, b = 0]) => hole.has(key(dx + a, dz + b)));
}

export function tower(ctx: BuildContext, t: Tower): void {
  const top = t.base + t.turns * 3 - 1;
  const p = shaft(t);
  walls(ctx, p, [t.base, top], false);
  for (const [x, , z] of cellsIn([p.x0, 0, p.z0, p.x1, 0, p.z1]))
    ctx.set(
      x,
      t.base - 1,
      z,
      (x + z) % 2 === 0 ? "polished_andesite" : "polished_diorite",
    );
  stair(ctx, t);
  well(ctx, t, top);
  dress(ctx, t, top);
  belfry(ctx, t);
  porthole(ctx, [t.x + 4, t.mark, p.z1], "front", "yellow_stained_glass");
  entrance(ctx, t);
}

/** A doorway three wide in the right wall, framed in blue. */
function entrance(ctx: BuildContext, t: Tower): void {
  const x = t.x + SIDE - 1;
  for (const [dz, v] of cellsIn([2, 0, 0, 6, 3, 0])) {
    const frame = dz === 2 || dz === 6 || v === 3;
    ctx.set(x, t.base + v, t.z + dz, frame ? BLUE : ctx.AIR);
    if (!frame) ctx.set(x + 1, t.base + v, t.z + dz, ctx.AIR);
  }
}
