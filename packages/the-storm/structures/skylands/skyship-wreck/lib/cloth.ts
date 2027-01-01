/** The gas bag after the crash: cloth over whatever held it up, and its hoops. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { lineCells } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { YARD } from "./ship.ts";

/** Height of the cloth over a column; null where it is torn, below 0 past the hem. */
export type Drape = (x: number, z: number) => number | null;

const CREAM = "white_wool";
const TEAL = "cyan_wool";
const STRIPE = "orange_wool";

/** The Skywrights' star on its roundel, or null beyond it. */
export function emblem(a: number, b: number): string | null {
  const r = Math.hypot(a, b);
  if (r > 4.5) return null;
  if (r > 3.2) return TEAL;
  const [p, q] = [Math.abs(a), Math.abs(b)];
  return p + q <= 1.6 || Math.min(p, q) < 0.6 ? STRIPE : CREAM;
}

/** Cloth colours by distance from the hem: teal, an orange line, then cream. */
export function livery(fromHem: number): string {
  if (fromHem < 3) return TEAL;
  return fromHem < 4 ? STRIPE : CREAM;
}

/**
 * Hangs cloth one block thick. Where it drops steeply each column reaches down
 * to its lowest neighbour, so the sheet has no gaps.
 */
export function drape(
  ctx: BuildContext,
  height: Drape,
  colour: (x: number, y: number, z: number) => string,
): void {
  const [x0, , z0, x1, , z1] = YARD;
  for (const [x, , z] of cellsIn([x0, 0, z0, x1, 0, z1])) {
    const top = height(x, z);
    if (top === null || top < 0) continue;
    const near = [
      height(x + 1, z),
      height(x - 1, z),
      height(x, z + 1),
      height(x, z - 1),
    ].map((h) => (h === null ? Math.round(top) : Math.round(h)));
    const low = Math.max(0, Math.min(Math.round(top), ...near));
    for (let y = low; y <= Math.round(top); y += 1)
      if (ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, colour(x, y, z));
  }
}

export type Hoop = {
  /** Middle of the hoop, at the height of its centre. */
  at: readonly [x: number, y: number, z: number];
  r: number;
  /** Degrees its plane is turned about the vertical. */
  yaw?: number;
  /** How far the top leans out of the plane. */
  lean?: number;
  /** Part of the circle still there, in degrees from the right side up. */
  from?: number;
  to?: number;
};

/** One wooden hoop of the gas bag, sunk in the ground at both ends. */
export function hoop(ctx: BuildContext, spec: Hoop): void {
  const { at, r, yaw = 0, lean = 0, from = -60, to = 240 } = spec;
  const turn = (yaw * Math.PI) / 180;
  const point = (degrees: number): readonly [number, number, number] => {
    const a = (degrees * Math.PI) / 180;
    const along = Math.cos(a) * r;
    const up = Math.sin(a) * r;
    const out = (up / r) * lean;
    return [
      Math.round(at[0] + along * Math.cos(turn) - out * Math.sin(turn)),
      Math.round(at[1] + up),
      Math.round(at[2] + along * Math.sin(turn) + out * Math.cos(turn)),
    ];
  };
  for (let a = from; a < to; a += 6) {
    const [p, q] = [point(a), point(Math.min(to, a + 6))];
    const steep = Math.abs(Math.cos((a * Math.PI) / 180)) > 0.7;
    const flat = Math.abs(Math.cos(turn)) > 0.7 ? "x" : "z";
    for (const [x, y, z] of lineCells(p, q))
      if (y >= -3 && /keep$|wool$/u.test(ctx.get(x, y, z)))
        ctx.set(x, y, z, `stripped_spruce_wood[axis=${steep ? "y" : flat}]`);
  }
}
