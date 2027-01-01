/**
 * Smooth solids in blocks: give a shape as a function of real coordinates and
 * each cell becomes the full block, stair or slab that follows it best. Use it
 * for hulls, curved roofs, beams, domes and anything else off the grid.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

/** True when the real point (x, y, z) lies in the solid. */
export type Inside = (x: number, y: number, z: number) => boolean;
export type Bounds = readonly [
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
];
/** One material in the three forms a fitted cell can take. */
export type Kit = {
  full: Material;
  stairs?: string | ((x: number, y: number, z: number) => string);
  slab?: string | ((x: number, y: number, z: number) => string);
};

type Fit =
  | { form: "full" }
  | { form: "slab"; type: "top" | "bottom" }
  | {
      form: "stairs";
      half: "top" | "bottom";
      facing: "north" | "south" | "east" | "west";
    };

/** Octant bit: +x is 1, +y is 2, +z is 4. */
const LOWER = [0, 1, 4, 5].reduce<number>((m, i) => m | (1 << i), 0);
const UPPER = [2, 3, 6, 7].reduce<number>((m, i) => m | (1 << i), 0);
const SIDE = {
  east: [1, 3, 5, 7],
  west: [0, 2, 4, 6],
  south: [4, 5, 6, 7],
  north: [0, 1, 2, 3],
} as const;
const FITS: [mask: number, fit: Fit][] = [
  [255, { form: "full" }],
  [LOWER, { form: "slab", type: "bottom" }],
  [UPPER, { form: "slab", type: "top" }],
  ...(["east", "west", "south", "north"] as const).flatMap(
    (facing): [number, Fit][] => {
      const side = SIDE[facing].reduce<number>((m, i) => m | (1 << i), 0);
      return [
        [LOWER | side, { form: "stairs", half: "bottom", facing }],
        [UPPER | side, { form: "stairs", half: "top", facing }],
      ];
    },
  ),
];

function bits(value: number): number {
  let count = 0;
  for (let v = value; v > 0; v >>= 1) count += v & 1;
  return count;
}

const pick = (
  value: string | ((x: number, y: number, z: number) => string),
  x: number,
  y: number,
  z: number,
): string => (typeof value === "string" ? value : value(x, y, z));

/** Every cell of a box, in x, y, z order. */
export function* cellsIn(
  bounds: Bounds,
): Generator<readonly [x: number, y: number, z: number]> {
  const [x0, y0, z0, x1, y1, z1] = bounds;
  for (let x = x0; x <= x1; x += 1)
    for (let y = y0; y <= y1; y += 1)
      for (let z = z0; z <= z1; z += 1) yield [x, y, z];
}

/** Which of a cell's eight half-block samples lie in the solid, as a bit mask. */
function sample(inside: Inside, x: number, y: number, z: number): number {
  let mask = 0;
  for (let i = 0; i < 8; i += 1) {
    const px = x + 0.25 + 0.5 * (i & 1);
    const py = y + 0.25 + 0.5 * ((i >> 1) & 1);
    const pz = z + 0.25 + 0.5 * ((i >> 2) & 1);
    if (inside(px, py, pz)) mask |= 1 << i;
  }
  return mask;
}

/** The form of `kit` closest to a sampled cell, or null to leave it empty. */
function bestFit(mask: number, kit: Kit): Fit | null {
  const filled = bits(mask);
  if (filled < 3) return null;
  // A cell split only by a vertical edge has no stair that fits: round it.
  if ((mask & LOWER) << 2 === (mask & UPPER))
    return filled < 4 ? null : { form: "full" };
  let best: Fit = { form: "full" };
  let cost = Infinity;
  for (const [candidate, fit] of FITS) {
    if (fit.form !== "full" && kit[fit.form] === undefined) continue;
    const difference = bits(candidate ^ mask);
    if (difference < cost) {
      cost = difference;
      best = fit;
    }
  }
  return filled < cost ? null : best;
}

/** The material for one fitted cell. */
function fitted(ctx: BuildContext, kit: Kit, fit: Fit): Material {
  if (fit.form === "slab" && kit.slab !== undefined) {
    const { slab } = kit;
    return (x, y, z) => ctx.mat.block(pick(slab, x, y, z), { type: fit.type });
  }
  if (fit.form === "stairs" && kit.stairs !== undefined) {
    const { stairs } = kit;
    return (x, y, z) =>
      ctx.mat.block(pick(stairs, x, y, z), {
        half: fit.half,
        facing: fit.facing,
      });
  }
  return kit.full;
}

export type Solid = {
  bounds: Bounds;
  inside: Inside;
  /** Chosen by position when a function, so one solid can carry a pattern. */
  kit: Kit | ((x: number, y: number, z: number) => Kit);
  /** Cells to consider at all (default: every one in the bounds). */
  keep?: (x: number, y: number, z: number) => boolean;
};

/**
 * Fills a smooth solid, choosing a full block, stair or slab per cell from the
 * eight half-block samples in it. This is what gives hulls and curved roofs
 * their line.
 */
export function fitSolid(ctx: BuildContext, solid: Solid): void {
  const { bounds, inside, kit, keep } = solid;
  for (const [x, y, z] of cellsIn(bounds)) {
    if (keep !== undefined && !keep(x, y, z)) continue;
    const mask = sample(inside, x, y, z);
    if (mask === 0) continue;
    const use = typeof kit === "function" ? kit(x, y, z) : kit;
    const fit = bestFit(mask, use);
    if (fit !== null) ctx.set(x, y, z, fitted(ctx, use, fit));
  }
}
