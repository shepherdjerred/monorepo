/** The shell, floor and ceiling every middle storey shares. */
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { FACES, oct, onFace, square, type Kit } from "./kit.ts";

/** Chooses a block by position and octagon distance from the axis. */
type Pattern = (x: number, z: number, d: number) => Material;

/** Outer wall of a middle floor: splayed head, body, flared foot. */
function middleRadius(y: number): number {
  if (y >= -3) return 13;
  if (y >= -14) return 12;
  return y === -15 ? 13 : 14;
}

/** Hanging parapet: one pale band per storey, dark merlons under it. */
function battlements(k: Kit): void {
  const { m } = k;
  k.each([-14, 14, -21, -16, -14, 14], (x, y, z) => {
    if (oct(x, z) !== 14) return;
    if (y === -17) k.set(x, y, z, m.pale);
    else if (y === -16) k.set(x, y, z, m.frame);
    else if (y === -18) k.set(x, y, z, m.deep);
    else if (k.merlon(x, z, 14, true)) k.set(x, y, z, m.frame);
  });
}

/**
 * The common body of a middle floor: octagonal walls (outer 12, inner room 10),
 * floor at -17, splayed head under the join ring and hanging battlements. The
 * room brings its own ceiling at -2, so lamps and piers hang from this part.
 */
export function middleShell(
  k: Kit,
  patterns: { floor: Pattern; ceiling: Pattern },
): void {
  const { m } = k;
  k.solid(
    [-14, 14, -17, -2, -14, 14],
    (x, y, z) => oct(x, z) <= middleRadius(y) && (oct(x, z) > 10 || y === -17),
    { material: m.deep, stairs: "deepslate_brick_stairs" },
  );
  k.each([-10, 10, -17, -2, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    if (y === -2) k.set(x, y, z, patterns.ceiling(x, z, d));
    else if (y > -17) k.set(x, y, z, k.air);
    else k.set(x, y, z, square(x, z) < 3 ? k.air : patterns.floor(x, z, d));
  });
  battlements(k);
  // Pilasters at the octagon corners run the whole height.
  for (const face of FACES) {
    for (const u of [-7, 7]) {
      const [x, z] = onFace(face, u, 13);
      k.box([x, x, -15, -2, z, z], m.frame);
    }
  }
}

/**
 * Windows on the four cut corners. The filling turns the corner in an L, so
 * panes and bars meet the wall on both sides.
 */
export function cornerWindows(
  k: Kit,
  [y0, y1]: readonly [number, number],
  filling: Material,
): void {
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const column = (a: number, b: number, from: number, to: number) =>
        [a * sx, a * sx, from, to, b * sz, b * sz] as const;
      for (const [a, b] of [
        [9, 9],
        [10, 9],
        [9, 10],
      ] as const) {
        k.box(column(a, b, y0, y1), filling);
        k.box(column(a, b, y0 - 1, y0 - 1), k.m.frame);
      }
      for (const [a, b] of [
        [11, 8],
        [8, 11],
      ] as const)
        k.box(column(a, b, y0 - 1, y1 + 1), k.m.frame);
    }
  }
}

/** A row of slits through a wall, one block wide and filled flush inside. */
export function slits(
  k: Kit,
  face: Dir,
  shape: { us: readonly number[]; y0: number; y1: number },
): void {
  const { us, y0, y1 } = shape;
  for (const u of us) {
    const [x, z] = onFace(face, u, 12);
    const [ix, iz] = onFace(face, u, 11);
    k.box([x, x, y0, y1, z, z], k.air);
    k.box([ix, ix, y0, y1, iz, iz], k.m.bars);
    k.set(x, y0 - 1, z, k.m.frame);
  }
}
