/** Toothed wheels, standing or lying. */
import type { Brush } from "./paint.ts";
import { COPPER, CUT } from "./stuff.ts";

export type Gear = {
  at: readonly [x: number, y: number, z: number];
  /** The plane it turns in: `flat` lies down, `front` faces the door. */
  plane: "flat" | "front";
  radius: number;
  teeth: number;
  /** Degrees. */
  turn?: number;
  spokes?: number;
  rim?: string;
  web?: string;
};

/** Which block a wheel has at an offset from its hub, or null. */
function wheel(made: Gear, u: number, v: number): string | null {
  const { radius, teeth, turn = 0, spokes = 4, rim = COPPER, web = CUT } = made;
  const d = Math.hypot(u, v);
  const angle = Math.atan2(v, u) + (turn * Math.PI) / 180;
  if (d > radius + 1.15) return null;
  if (d > radius) {
    // A tooth needs a neighbour in the rim, or it would hang in the air.
    const inward = Math.min(
      Math.hypot(Math.abs(u) - 1, v),
      Math.hypot(u, Math.abs(v) - 1),
    );
    return Math.cos(angle * teeth) > 0 && inward <= radius ? rim : null;
  }
  if (d > radius - 1) return rim;
  if (d < 1.3) return web;
  const beat = Math.PI / spokes;
  const off = Math.abs((((angle % beat) + beat) % beat) - beat / 2);
  return (beat / 2 - off) * d < 0.62 ? web : null;
}

export function gear(b: Brush, g: Gear): void {
  const [x, y, z] = g.at;
  const reach = Math.ceil(g.radius + 1);
  const side = (i: number) => (i % (2 * reach + 1)) - reach;
  for (let i = 0; i < (2 * reach + 1) ** 2; i += 1) {
    const u = side(i);
    const v = Math.floor(i / (2 * reach + 1)) - reach;
    const block = wheel(g, u, v);
    if (block === null) continue;
    if (g.plane === "flat") b.put(x + u, y, z + v, block);
    else b.put(x + u, y + v, z, block);
  }
}
