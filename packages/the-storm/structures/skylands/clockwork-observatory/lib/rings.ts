/**
 * The great rings round the dome. All are circles about one point, so each
 * meets the level ring on two sides and is carried by it, however it is tilted.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { brush, disc, type Brush, type Cell } from "./paint.ts";
import { BULB, COPPER, CUT, DRUM, glow, LOFT } from "./stuff.ts";

/** A ring by the line it turns about: bearing and tilt from upright, degrees. */
export type Ring = { bearing: number; tilt: number; metal?: string };

const MIDDLE_Y = LOFT + 1;
const INNER = 18.4;
const OUTER = 20.45;

type Plane = {
  normal: readonly [number, number, number];
  side: readonly [number, number, number];
  up: readonly [number, number, number];
  metal: string;
};

/** A ring that stands on the line at `bearing`, leaning over by `tilt`. */
function plane({ bearing, tilt, metal = COPPER }: Ring): Plane {
  const [a, t] = [(bearing * Math.PI) / 180, (tilt * Math.PI) / 180];
  const side = [Math.sin(a), 0, Math.cos(a)] as const;
  const lean = [Math.cos(a), 0, -Math.sin(a)] as const;
  return {
    side,
    up: [lean[0] * Math.sin(t), Math.cos(t), lean[2] * Math.sin(t)],
    normal: [lean[0] * Math.cos(t), -Math.sin(t), lean[2] * Math.cos(t)],
    metal,
  };
}

const dot = (
  a: readonly number[],
  [x, y, z]: readonly [number, number, number],
) => (a[0] ?? 0) * x + (a[1] ?? 0) * y + (a[2] ?? 0) * z;

function metalAt(p: Plane, { x, y, z }: Cell): string | null {
  const at = [x, y - MIDDLE_Y, z] as const;
  const far = Math.hypot(...at);
  if (far < INNER || far > OUTER || Math.abs(dot(p.normal, at)) > 1.05)
    return null;
  const angle = (Math.atan2(dot(p.up, at), dot(p.side, at)) * 180) / Math.PI;
  const mark = Math.abs(angle - Math.round(angle / 30) * 30);
  if (mark < 2.4) return BULB;
  return far > 19.6 ? p.metal : CUT;
}

/** Cells that the drum, the platform and the level ring may use. */
function taken({ y, r }: Cell): boolean {
  if (y > LOFT + 1) return false;
  if (y >= LOFT) return r < 20.5;
  return r < DRUM || (r < 17.7 && y > 19);
}

function carry(b: Brush, x: number, y: number, z: number): void {
  const cell = { x, y, z, r: Math.hypot(x, z), bearing: 0 };
  if (!taken(cell) && cell.r <= 21) b.put(x, y, z, CUT);
}

export function rings(ctx: BuildContext, set: readonly Ring[]): void {
  const b = brush(ctx);
  const planes = set.map((ring) => plane(ring));
  b.paint(disc(OUTER, [6, 48]), (c) => {
    if (taken(c)) return null;
    for (const p of planes) {
      const metal = metalAt(p, c);
      if (metal !== null) return metal;
    }
    return null;
  });
  // Bearings where a ring crosses the level one.
  for (const { side } of planes)
    for (const s of [-20.9, -20, 20, 20.9])
      for (let y = LOFT - 2; y <= LOFT + 4; y += 1)
        carry(b, Math.round(side[0] * s), y, Math.round(side[2] * s));
  glow(
    b,
    [6, 49],
    (x, y, z) => !taken({ x, y, z, r: Math.hypot(x, z), bearing: 0 }),
  );
}

const OLD = "waxed_oxidized_copper";

/** Four ways the rings have come to rest, and the way they should stand. */
export const SETS = {
  crossed: [
    { bearing: 90, tilt: 0 },
    { bearing: 0, tilt: 35, metal: OLD },
    { bearing: 0, tilt: -35 },
  ],
  fanned: [
    { bearing: 90, tilt: 8 },
    { bearing: 90, tilt: 36, metal: OLD },
    { bearing: 90, tilt: 66 },
  ],
  globe: [
    { bearing: 30, tilt: 0 },
    { bearing: 90, tilt: 0, metal: OLD },
    { bearing: 150, tilt: 0 },
  ],
  fallen: [
    { bearing: 45, tilt: 24 },
    { bearing: 120, tilt: 52, metal: OLD },
    { bearing: 0, tilt: 70 },
  ],
  aligned: [{ bearing: 90, tilt: 23 }],
} satisfies Record<string, readonly Ring[]>;
