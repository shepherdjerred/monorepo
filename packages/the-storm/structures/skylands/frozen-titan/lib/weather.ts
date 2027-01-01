/** Snow on top of the titan, icicles below it, and light against spawns. */
import { cells, type Forge, type Point, type Reach } from "./form.ts";
import { ICE, DEEP_ICE } from "./plate.ts";

type Reachable = {
  /** Every third column has lights, counted from xs[0] and zs[1]. */
  xs: Reach;
  zs: Reach;
  /** Icicles hang only from above `low`; snow lies only below `high`. */
  low: number;
  high: number;
};

const DEPTH = 90;

/** The first cell of this part in a column, looking up or down. */
function firstFrom(f: Forge, [x, y, z]: Point, step: 1 | -1): number | null {
  for (let v = y; Math.abs(v - y) < DEPTH; v += step)
    if (!f.bare([x, v, z])) return v;
  return null;
}

function icicle(f: Forge, at: Point, { low }: Reachable): void {
  const [x, y, z] = at;
  const pick = (((x * 7 + z * 13) % 11) + 11) % 11;
  if (y < low || pick > 1 || f.grain(at, 5, 31) < 0.42) return;
  const long = 2 + ((((x * 5 + z * 3) % 5) + 5) % 5);
  for (let d = 1; d <= long; d += 1) {
    const cell: Point = [x, y - d, z];
    if (!f.bare(cell) || f.spare(cell)) return;
    f.set(cell, d < long - 1 ? ICE : DEEP_ICE);
  }
}

/** Unseen lights on every ledge of a column, also under overhangs. */
function glow(f: Forge, [x, , z]: Point, [low, high]: Reach): void {
  let ledge = !f.bare([x, low - 1, z]);
  for (let y = low; y < high; y += 1) {
    const at: Point = [x, y, z];
    const open = f.bare(at) && f.bare([x, y + 1, z]) && !f.spare(at);
    if (open && ledge) f.set(at, "light[level=15]");
    ledge = !open && !f.bare(at);
  }
}

/** Snow on one cell that faces the sky. */
function settle(f: Forge, at: Point): void {
  const [x, y, z] = at;
  if (f.spare([x, y + 1, z])) return;
  if (f.grain(at, 6, 21) > 0.44) f.set(at, "snow_block");
}

/** Weathers a finished part. Only for shapes: rooms are closed by now. */
export function weather(f: Forge, area: Reachable): void {
  cells(area.xs, [0, 0], area.zs, ([x, , z]) => {
    const under = firstFrom(f, [x, -14, z], 1);
    if (under !== null) icicle(f, [x, under, z], area);
    const top = firstFrom(f, [x, DEPTH - 30, z], -1);
    if (top !== null && top <= area.high) settle(f, [x, top, z]);
    const lit = (x - area.xs[0]) % 3 === 0 && (area.zs[1] - z) % 3 === 0;
    if (lit) glow(f, [x, 0, z], [1, DEPTH - 30]);
  });
}
