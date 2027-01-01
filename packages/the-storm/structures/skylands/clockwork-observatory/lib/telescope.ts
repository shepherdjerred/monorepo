/** The great telescope: it leans out through the slit of the dome. */
import type { Brush, Cell } from "./paint.ts";
import { COPPER, CUT, DARK, LOFT } from "./stuff.ts";

const EYE = [29.5, -6] as const;
const LONG = 18;
const SLOPE = Math.SQRT1_2;

/** Distance along the tube and from its axis. It lies in the plane x = 0. */
function along({ x, y, z }: Cell): { s: number; d: number } {
  const [v, w] = [y - EYE[0], z - EYE[1]];
  return { s: (v + w) * SLOPE, d: Math.hypot(x, (v - w) * SLOPE) };
}

function tube(c: Cell): string | null {
  const { s, d } = along(c);
  if (s < -1.5 || s > LONG) return null;
  if (s < 2) return d < 1.1 ? DARK : null;
  const wide = s < 8 ? 1.9 : 2.5;
  if (d > wide) return null;
  if (s > LONG - 1.4) return d > 1.7 ? CUT : "light_blue_stained_glass";
  const band = Math.abs(s - 8.5) < 0.8 || Math.abs(s - 14) < 0.8;
  return band ? "waxed_oxidized_copper" : COPPER;
}

export function telescope(b: Brush): void {
  const floor = LOFT + 1;
  b.paint({ x: [-3, 3], y: [floor, 37], z: [-2, 2] }, ({ x, y, z, r }) => {
    if (y < floor + 2) return r < 3 ? "polished_andesite" : null;
    if (y < 32) return r < 1.9 ? CUT : null;
    const fork = Math.abs(x) === 3 && Math.abs(z) < 2;
    if (y === 32 || y === 33) return Math.abs(z) < 2 ? CUT : null;
    return fork && y < 38 - Math.abs(z) ? CUT : null;
  });
  b.paint({ x: [-3, 3], y: [27, 44], z: [-9, 10] }, tube);
  // The observer's seat, turned to the eyepiece.
  b.put(0, floor, -9, "spruce_stairs[facing=north,half=bottom]");
}
