/** The stair every floor shares, its rails and the shaft around it. */
import { onFace, square, type Kit } from "./kit.ts";

/** Outer treads in climbing order; surface rises half a block per tread. */
const TREADS: readonly (readonly [number, number])[] = [
  [1, 2],
  [2, 2],
  [2, 1],
  [2, 0],
  [2, -1],
  [2, -2],
  [1, -2],
  [0, -2],
  [-1, -2],
  [-2, -2],
  [-2, -1],
  [-2, 0],
  [-2, 1],
  [-2, 2],
  [-1, 2],
  [0, 2],
];
/** Inner treads, one per two outer ones, level with every second outer tread. */
const INNER: readonly (readonly [number, number, number])[] = [
  [1, 1, 0],
  [1, 0, 1],
  [1, -1, 2],
  [0, -1, 3],
  [-1, -1, 4],
  [-1, 0, 5],
  [-1, 1, 6],
  [0, 1, 7],
];

/** Bars on the outer sides of one tread, leaving the front landing open. */
function treadRail(
  k: Kit,
  [x, z]: readonly [number, number],
  cell: number,
  turn: number,
): void {
  const sides: (readonly [number, number])[] = [];
  if (Math.abs(x) === 2) sides.push([Math.sign(x) * 3, z]);
  // The ribbon has a one-block gap behind the newel, at x 0.
  if (x !== 0 && Math.abs(z) === 2) sides.push([x, Math.sign(z) * 3]);
  for (const [rx, rz] of sides) {
    const door = rz === 3 && Math.abs(rx) <= 1;
    for (const h of [cell, cell + 1]) {
      // The top cell of a turn belongs to the floor above.
      if ((door && h <= turn + 2) || h >= turn + 7) continue;
      k.set(rx, h, rz, k.m.bars);
    }
  }
}

/**
 * One turn of the shared stair in cells y .. y + 7 of the central 5x5. You
 * step on and off at the front (x -1..1, z 3) at the feet levels y and y + 8.
 * `rail` adds a ribbon of bars for turns that stand free in a room.
 */
export function spiral(k: Kit, y: number, rail = false): void {
  const { mat, m } = k;
  k.box([-2, 2, y, y + 7, -2, 2], k.air);
  const slab = (id: string, top: boolean) =>
    mat.block(id, { type: top ? "top" : "bottom" });
  TREADS.forEach(([x, z], s) => {
    const cell = y + Math.floor(s / 2);
    k.set(x, cell, z, slab("polished_tuff_slab", s % 2 === 1));
    if (rail) treadRail(k, [x, z], cell, y);
  });
  for (const [x, z, c] of INNER) {
    k.set(x, y + c, z, slab("polished_deepslate_slab", true));
  }
  for (let i = 0; i < 8; i += 1) {
    k.set(
      0,
      y + i,
      0,
      i === 3
        ? mat.block(rail ? "sea_lantern" : "chiseled_tuff_bricks")
        : m.dark,
    );
  }
}

/** Bars around the stair hole in a floor, open at the front landing. */
export function stairRail(k: Kit, feet: number): void {
  k.each([-3, 3, feet, feet, -3, 3], (x, y, z) => {
    if (square(x, z) !== 3 || (z === 3 && Math.abs(x) <= 1)) return;
    k.set(
      x,
      y,
      z,
      Math.abs(x) === 3 && Math.abs(z) === 3
        ? k.mat.block("polished_deepslate_wall")
        : k.m.bars,
    );
    if (Math.abs(x) === 3 && Math.abs(z) === 3) k.set(x, y + 1, z, k.m.lamp);
  });
}

/** Lined shaft walls around one turn, with lantern niches. */
export function shaftLining(k: Kit, y: number): void {
  const { m } = k;
  k.each([-4, 4, y, y + 7, -4, 4], (x, cy, z) => {
    if (square(x, z) < 3) return;
    // The outer course is ragged, so the lining bonds with the rock.
    const niche = Math.min(Math.abs(x), Math.abs(z)) <= 1;
    if (
      !niche &&
      square(x, z) === 4 &&
      k.ctx.noise(x * 3 + cy, z * 3 - cy, { scale: 4, salt: 7 }) > 0.55
    )
      return;
    const rib = Math.abs(x) >= 3 && Math.abs(z) >= 3;
    k.set(x, cy, z, rib ? m.frame : cy === y + 7 ? m.pale : m.deep);
  });
  for (const [face, h] of [
    ["right", 4],
    ["back", 6],
    ["left", 1],
  ] as const) {
    const [x, z] = onFace(face, 0, 3);
    k.set(x, y + h, z, m.lamp);
    k.set(x, y + h + 1, z, k.air);
  }
  // The front niche sits above the tread that passes there.
  k.set(0, y + 2, 3, m.lamp);
  k.set(0, y + 3, 3, k.air);
}
