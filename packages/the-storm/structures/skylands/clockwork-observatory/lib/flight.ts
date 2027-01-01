/** The two inner stairs. Both run from the front to the back along a side. */
import { EMPTY, type Brush, type Cell } from "./paint.ts";
import { BULB, CUT, DARK, PALE } from "./stuff.ts";

type Flight = { side: 1 | -1; floor: number; rise: number };

/** Treads at x 8 and 9 on one side; the lowest at z 5. Solid down to the floor. */
export function flight(b: Brush, { side, floor, rise }: Flight): void {
  for (let i = 0; i < rise - 1; i += 1) {
    const y = floor + 1 + i;
    const z = 5 - i;
    for (const x of [7, 8, 9, 10, 11]) {
      const tread = x === 8 || x === 9;
      const top = Math.min(floor + rise - 1, tread ? y - 1 : y + 2);
      if (Math.hypot(x, z) >= 12) continue;
      b.paint(
        { x: [x * side, x * side], y: [floor + 1, top], z: [z, z] },
        (c) => skin(c, top),
      );
      if (tread) step(b, x * side, y, z);
    }
  }
}

/** Under the stair: panels between dark posts, and a copper hand rail. */
function skin({ x, y, z }: Cell, top: number): string {
  if (y === top && Math.abs(x) === 7) return CUT;
  const post = z % 4 === 1 || z % 4 === -3;
  // The lamps are in the wall beside the treads, and light both sides.
  if (post && y === top - 1 && Math.abs(x) === 7) return BULB;
  return post ? DARK : PALE;
}

function step(b: Brush, x: number, y: number, z: number): void {
  b.put(x, y, z, `${CUT}_stairs[facing=north,half=bottom]`);
}

/** The hole in the floor above, its last step, and a wall round it. */
export function opening(b: Brush, { side, floor, rise }: Flight): void {
  const y = floor + rise;
  const last = 6 - rise;
  const xs = side > 0 ? ([8, 9] as const) : ([-9, -8] as const);
  b.paint({ x: xs, y: [y, y], z: [last, last + 5] }, () => EMPTY);
  for (const x of xs) {
    step(b, x, y, last);
    b.put(x, y, last + 6, PALE);
    b.put(x, y + 1, last + 6, CUT);
  }
  b.paint(
    { x: [7 * side, 7 * side], y: [y + 1, y + 1], z: [last, last + 6] },
    () => CUT,
  );
  for (const x of [10, 11])
    b.paint(
      { x: [x * side, x * side], y: [y + 1, y + 1], z: [last, last + 6] },
      (c) => (c.r < 12 ? CUT : null),
    );
}
