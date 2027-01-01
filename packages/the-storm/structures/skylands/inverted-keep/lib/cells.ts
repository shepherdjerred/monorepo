import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellBlock } from "./cell-rooms.ts";
import {
  FACES,
  INWARD,
  kit,
  oct,
  onFace,
  square,
  type Kit,
  type Part,
} from "./kit.ts";
import { cornerWindows, middleShell, slits } from "./middle.ts";
import { arrival, stairHead, type StairStyle } from "./stair.ts";

const STYLE: StairStyle = {
  tread: "cobbled_deepslate_slab",
  string: "deepslate_bricks",
  rail: "iron_bars",
  post: "deepslate_brick_wall",
};

/** Rough cobbles in the cells, a dressed walk round the well. */
function cellFloor(x: number, z: number, d: number): string {
  if (d === 7 || square(x, z) === 3) return "polished_tuff";
  if (d > 7) return (x * 3 + z * 5) % 4 === 0 ? "tuff" : "cobbled_deepslate";
  return "deepslate_bricks";
}
/** Eight heavy ribs meet over the well. */
function cellCeiling(x: number, z: number, d: number): string {
  const rib = Math.min(Math.abs(x), Math.abs(z)) === 0;
  if (rib || d === 7 || Math.abs(x) === Math.abs(z))
    return "polished_blackstone_bricks";
  return "cobbled_deepslate";
}

/** A hanging cage: 3x3 bars between two plates on a chain. */
function cage(
  k: Kit,
  [x, y, z]: readonly [number, number, number],
  top: number,
): void {
  const { m, mat, set } = k;
  for (let cy = y + 5; cy <= top; cy += 1) set(x, cy, z, m.chain);
  k.each([x - 1, x + 1, y + 1, y + 3, z - 1, z + 1], (cx, cy, cz) => {
    set(cx, cy, cz, cx === x && cz === z ? k.air : m.bars);
  });
  for (const [cy, type] of [
    [y, "top"],
    [y + 4, "bottom"],
  ] as const) {
    const plate = mat.block("polished_blackstone_brick_slab", { type });
    k.box([x - 1, x + 1, cy, cy, z - 1, z + 1], plate);
    set(x, cy, z, m.dark);
  }
  set(x, y + 1, z, mat.block("skeleton_skull", { rotation: "3" }));
  set(x, y - 1, z, m.lampHung);
}

/** Upper walk round the well, and the bridge to it. */
function upperWalk(k: Kit): void {
  const { m, set } = k;
  k.each([-10, 10, -9, -9, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    if (d >= 5 || (Math.abs(x) <= 1 && z >= 3))
      set(x, y, z, d >= 5 && d <= 7 ? m.frame : m.floor);
  });
  k.each([-5, 5, -8, -8, -5, 5], (x, y, z) => {
    if (oct(x, z) === 5 && !(z === 5 && Math.abs(x) <= 1))
      set(x, y, z, STYLE.rail);
  });
  for (const x of [-2, 2]) {
    set(x, -9, 4, m.frame);
    set(x, -8, 4, STYLE.rail);
  }
}

type Spot = { u: number; d: number };
/** A pen in the back bay: u along the wall, d out from the axis. */
function backPen(k: Kit) {
  return {
    column: ({ u, d }: Spot, y0: number, y1: number, id: string) => {
      const [x, z] = onFace("back", u, d);
      if (y1 >= y0) k.box([x, x, y0, y1, z, z], id);
    },
    step: ({ u, d }: Spot, y: number, ascend: Dir) => {
      const [x, z] = onFace("back", u, d);
      k.set(x, y, z, k.stair("cobbled_deepslate_stairs", ascend, "bottom"));
    },
  };
}

/** The upper lane: along the outer wall, down to the half landing. */
function upperLane(k: Kit): void {
  const { column, step } = backPen(k);
  const { air } = k;
  for (const [u, y] of [
    [2, -9],
    [1, -10],
    [0, -11],
    [-1, -12],
  ] as const) {
    for (const d of [9, 10]) {
      column({ u, d }, -16, y - 1, "deepslate_bricks");
      column({ u, d }, y, -3, air);
      step({ u, d }, y, "left");
    }
    if (u === 2) continue;
    // The wall between the lanes is the parapet of this one.
    column({ u, d: 8 }, -16, y + 1, "deepslate_bricks");
    column({ u, d: 8 }, y + 2, y + 3, "iron_bars");
    column({ u, d: 8 }, y + 4, -3, air);
  }
  for (const d of [8, 9, 10]) {
    column({ u: -2, d }, -12, -3, air);
    column({ u: -2, d }, -16, -14, "deepslate_bricks");
    column({ u: -2, d }, -13, -13, "polished_deepslate");
  }
  column({ u: 1, d: 7 }, -8, -8, "iron_bars");
  k.pendant(2, -3, -9, 3);
}

/** The lower lane: two wide, back along the walk to the floor. */
function lowerLane(k: Kit): void {
  const { column, step } = backPen(k);
  for (const d of [6, 7]) {
    column({ u: -2, d }, -16, -14, "deepslate_bricks");
    column({ u: -2, d }, -13, -13, "polished_deepslate");
    column({ u: -2, d }, -12, -10, k.air);
    column({ u: 2, d }, -16, -10, k.air);
  }
  for (const [u, y] of [
    [-1, -13],
    [0, -14],
    [1, -15],
    [2, -16],
  ] as const) {
    for (const d of [6, 7]) {
      column({ u, d }, -16, y - 1, "deepslate_bricks");
      column({ u, d }, y, -10, k.air);
      step({ u, d }, y, "right");
    }
    if (u === 2) continue;
    column({ u, d: 5 }, -16, y, "deepslate_bricks");
    column({ u, d: 5 }, y + 1, y + 2, "iron_bars");
  }
  // The half landing looks over the walk, so it is railed on two sides.
  for (const spot of [
    { u: -2, d: 5 },
    { u: -3, d: 5 },
    { u: -3, d: 6 },
  ]) {
    column(spot, -16, -13, "deepslate_bricks");
    column(spot, -12, -11, "iron_bars");
  }
}

/**
 * The guard stair fills the back bay of both rings. It is the only way between
 * them, so everyone who comes down the keep walks round the well.
 */
function guardStair(k: Kit): void {
  const { column } = backPen(k);
  for (const d of [8, 9, 10])
    for (const u of [-2, -1, 0, 1]) column({ u, d }, -9, -9, k.air);
  column({ u: 2, d: 7 }, -8, -6, k.air);
  column({ u: 2, d: 8 }, -16, -10, k.air);
  upperLane(k);
  lowerLane(k);
}

/** The watch light: one bright ring under the landing, seen from every cell. */
function watchLight(k: Kit): void {
  for (const face of FACES) {
    const [x, z] = onFace(face, 0, 3);
    k.set(x, -10, z, "sea_lantern");
    const [lx, lz] = onFace(face, 4, 5);
    k.pendant(lx, -3, lz, 3);
  }
}

function barredWalls(k: Kit): void {
  const { m, set } = k;
  for (const y of [-14, -6]) cornerWindows(k, [y, y + 2], m.bars);
  for (const face of FACES) {
    for (const y of [-14, -6]) {
      k.lancet(
        face,
        { u: 0, y0: y, y1: y + 2, hw: 1 },
        { outer: 12, inner: 11, glass: m.bars },
      );
      slits(k, face, { us: [-5, 5], y0: y, y1: y + 2 });
    }
    for (let u = -6; u <= 6; u += 1) {
      const [x, z] = onFace(face, u, 13);
      set(x, -9, z, k.stair("deepslate_brick_stairs", INWARD[face], "top"));
    }
  }
}

function cageBooms(k: Kit): void {
  const { m, set } = k;
  for (const [face, u, drop, reach] of [
    ["front", 8, 16, 18],
    ["right", -8, 11, 18],
    ["back", 8, 19, 17],
    ["left", -8, 13, 19],
  ] as const) {
    for (let d = 12; d <= reach; d += 1) {
      const [x, z] = onFace(face, u, d);
      set(x, -6, z, m.frame);
      if (d >= 17) continue;
      const brace = k.stair("polished_tuff_stairs", INWARD[face], "top");
      set(x, -7, z, d < 15 ? m.frame : brace);
    }
    const [x, z] = onFace(face, u, reach);
    set(x, -5, z, m.frame);
    cage(k, [x, -6 - drop, z], -7);
  }
}

/** The panopticon: two rings of cells looking in at the one stair. */
export const cells: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  middleShell(k, { floor: cellFloor, ceiling: cellCeiling });
  barredWalls(k);
  upperWalk(k);
  cellBlock(k, -16);
  cellBlock(k, -8);
  guardStair(k);
  arrival(k, STYLE);
  watchLight(k);
  stairHead(k, -16, STYLE);
  cageBooms(k);
};
