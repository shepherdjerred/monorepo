import {
  cornerSlits,
  FACES,
  INWARD,
  kit,
  middleFloor,
  middleShell,
  oct,
  onFace,
  type Kit,
  type Part,
} from "./kit.ts";
import { spiral, stairRail } from "./stair.ts";

/** A hanging cage: 3x3 bars between two plates on a chain. */
function cage(
  k: Kit,
  [x, y, z]: readonly [number, number, number],
  top: number,
): void {
  const { m, mat, set } = k;
  for (let cy = y + 5; cy <= top; cy += 1) set(x, cy, z, m.chain);
  k.box(
    [x - 1, x + 1, y, y, z - 1, z + 1],
    mat.block("polished_blackstone_brick_slab", { type: "top" }),
  );
  set(x, y, z, m.dark);
  k.each([x - 1, x + 1, y + 1, y + 3, z - 1, z + 1], (cx, cy, cz) => {
    set(cx, cy, cz, cx === x && cz === z ? k.air : m.bars);
  });
  k.box(
    [x - 1, x + 1, y + 4, y + 4, z - 1, z + 1],
    mat.block("polished_blackstone_brick_slab", { type: "bottom" }),
  );
  set(x, y + 4, z, m.dark);
  set(x, y + 1, z, mat.block("skeleton_skull", { rotation: "3" }));
  set(x, y - 1, z, m.lampHung);
}

function cellBlock(k: Kit, feet: number): void {
  const { m, mat, set } = k;
  const top = feet === -16 ? -10 : -3;
  k.each([-10, 10, feet, top, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d < 7 || d > 10) return;
    const a = Math.abs(x);
    const b = Math.abs(z);
    const wall = (a === 3 && b >= 7) || (b === 3 && a >= 7);
    if (wall) set(x, y, z, d === 7 ? m.frame : m.deep);
    else if (d === 7) {
      set(x, y, z, y > feet + 3 ? m.deep : m.bars);
      if (y === feet + 4) set(x, y, z, m.pale);
    }
  });
  // Doors stand open: one per cell.
  for (const face of FACES) {
    const [x, z] = onFace(face, 1, 7);
    k.box([x, x, feet, feet + 2, z, z], k.air);
    const [sx, sz] = onFace(face, -2, 10);
    set(sx, feet, sz, mat.block("barrel", { facing: "up" }));
    const [bx, bz] = onFace(face, 0, 9);
    k.pendant(bx, top, bz, feet === -16 ? 2 : 3);
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      // The corner door is one wide, through the bend of the bars.
      for (const [a, b] of [
        [6, 7],
        [7, 7],
      ] as const)
        k.box([a * sx, a * sx, feet, feet + 2, b * sz, b * sz], k.air);
      k.pendant(sx * 8, top, sz * 8, feet === -16 ? 2 : 3);
    }
  }
}

/** Upper ring floor, walk and bridge. */
function upperWalk(k: Kit): void {
  const { m, set } = k;
  k.each([-10, 10, -9, -9, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    if (d >= 5 || (Math.abs(x) <= 1 && z >= 3))
      set(x, y, z, d === 5 ? m.pale : d === 6 || d === 7 ? m.frame : m.floor);
  });
  k.each([-5, 5, -8, -8, -5, 5], (x, y, z) => {
    if (oct(x, z) === 5 && !(z === 5 && Math.abs(x) <= 1)) set(x, y, z, m.bars);
  });
  for (const x of [-2, 2])
    for (const z of [4]) {
      set(
        x,
        -9,
        z,
        k.stair("polished_tuff_stairs", x < 0 ? "right" : "left", "top"),
      );
      set(x, -8, z, m.bars);
    }
}

/** Lamps on the walk, and what the cells still hold. */
function lampsAndOccupants(k: Kit): void {
  const { mat, set } = k;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      k.pendant(sx * 4, -10, sz * 5, 2);
      k.pendant(sx * 5, -3, sz * 5, 3);
    }
  // Occupants.
  set(0, -16, -10, mat.block("skeleton_skull", { rotation: "0" }));
  set(9, -16, 8, mat.block("skeleton_skull", { rotation: "6" }));
  set(-9, -8, 8, mat.block("chest", { facing: "east" }));
  set(-8, -16, -9, mat.block("cobweb"));
  set(9, -8, -8, mat.block("cobweb"));
  set(10, -8, 1, mat.block("gray_carpet"));
  set(10, -8, 0, mat.block("gray_carpet"));
}

function barredWalls(k: Kit): void {
  const { m, set } = k;
  for (const y of [-14, -6])
    cornerSlits(k, [y, y + 2], { filling: m.bars, jamb: m.frame });
  // Outside: barred slits, and cages on booms.
  for (const face of FACES) {
    for (const y of [-13, -5]) {
      k.lancet(
        face,
        { u: 0, y0: y - 1, y1: y + 1, hw: 1 },
        {
          outer: 12,
          inner: 11,
          glass: m.bars,
          frame: m.frame,
        },
      );
      for (const u of [-5, 5]) {
        const [x, z] = onFace(face, u, 12);
        const [ix, iz] = onFace(face, u, 11);
        k.box([x, x, y - 1, y + 1, z, z], k.air);
        k.box([ix, ix, y - 1, y + 1, iz, iz], m.bars);
        set(x, y - 2, z, m.pale);
      }
    }
    for (let u = -7; u <= 7; u += 1) {
      const [x, z] = onFace(face, u, 13);
      set(
        x,
        -9,
        z,
        Math.abs(u) === 7
          ? m.pale
          : k.stair("deepslate_brick_stairs", INWARD[face], "top"),
      );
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
      if (d < 17)
        set(
          x,
          -7,
          z,
          d < 15
            ? m.frame
            : k.stair("polished_tuff_stairs", INWARD[face], "top"),
        );
    }
    const [x, z] = onFace(face, u, reach);
    set(x, -5, z, m.pale);
    cage(k, [x, -6 - drop, z], -7);
  }
}

/** The panopticon: two rings of cells looking in at the one stair. */
export const cells: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  middleShell(k);
  middleFloor(k);
  upperWalk(k);
  cellBlock(k, -16);
  cellBlock(k, -8);
  spiral(k, -8, true);
  spiral(k, -16, true);
  stairRail(k, -16);
  lampsAndOccupants(k);
  barredWalls(k);
  cageBooms(k);
};
