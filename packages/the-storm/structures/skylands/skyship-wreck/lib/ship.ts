/**
 * The lost skyship, big sister of the one at the Skyport: her lines, planking
 * and decks in her own right (u), up (v) and front (w). Cell 0,0,0 is the first
 * air over the main deck, amidships. A wreck is this ship in some pose.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  type Bounds,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  cutCopper,
  fitPosed,
  planks,
  toLocal,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

/** No part of any wreck leaves this box. */
export const YARD: Bounds = [-28, -6, -28, 28, 43, 28];

export const STERN = -23;
export const BOW = 22;
/** Floors you walk on, by height: the hold, the main deck, and the raised ends. */
export const DECK = {
  hold: -7,
  main: 0,
  fore: 4,
  quarter: 5,
  poop: 10,
} as const;
/** Where the raised decks begin. */
export const FORE = 12;
export const QUARTER = -7;
export const POOP = -15;

/** Top of the rail: stepped up over the castles, and swept up at both ends. */
export function sheer(w: number): number {
  const sweep = 1.6 * (w / BOW) ** 2;
  if (w < POOP) return DECK.poop + 1.2 + sweep;
  if (w < QUARTER) return DECK.quarter + 1.5 + sweep;
  return (w > FORE ? DECK.fore : DECK.main) + 1.5 + sweep;
}

/** Bottom of the hull, which curves up to the stem and to the sternpost. */
export function keel(w: number): number {
  const fore = Math.max(0, (w - 4) / (BOW - 4)) ** 2.4 * 11;
  const aft = Math.max(0, (-w - 10) / 13) ** 2 * 5;
  return -11 + fore + aft;
}

/** Half breadth at a height and a station, or -1 outside the ship. */
export function beamAt(v: number, w: number): number {
  const low = keel(w);
  if (v <= low || v > sheer(w) || w < STERN || w > BOW) return -1;
  const ahead = Math.max(0, w / BOW);
  const astern = Math.max(0, w / STERN);
  const plan = (1 - ahead ** 2.6) * (1 - 0.28 * astern ** 2);
  const bilge = Math.min(1, (v - low) / (1 - low)) ** 0.42;
  // Above the main deck the sides lean in again.
  const lean = 1 - 0.022 * Math.max(0, v - 1);
  return 7.4 * plan * bilge * lean;
}

/** How far inside the planking a point is; negative outside the ship. */
export function depthIn(u: number, v: number, w: number): number {
  const side = beamAt(v, w) - Math.abs(u);
  if (side <= 0) return side;
  // Under the keel and past the ends the planking closes the shape off.
  for (const inset of [0.6, 1.3])
    for (const at of [
      beamAt(v - inset, w),
      beamAt(Math.min(v, sheer(w + inset) - 0.1), w + inset),
      beamAt(Math.min(v, sheer(w - inset) - 0.1), w - inset),
    ])
      if (at < Math.abs(u)) return Math.min(side, inset - 0.5);
  return side;
}

export const SKIN = 1.25;

/** Which part of the ship this piece of wreck is. */
export type Part = (u: number, v: number, w: number) => boolean;
export type Paint = (u: number, v: number, w: number) => Kit;

export const OAK = planks("dark_oak");
export const SPRUCE = planks("spruce");
export const TEAL = cutCopper("waxed_oxidized");
export const CREAM: Kit = {
  full: "smooth_quartz",
  stairs: "smooth_quartz_stairs",
  slab: "smooth_quartz_slab",
};
const GLASS: Kit = { full: "glass" };

/** Strakes of the lower hull, from the wale at the main deck downwards. */
function lower(v: number, w: number): Kit {
  if (v > -1.4) return TEAL;
  if (v > -4.6) return CREAM;
  if (v > -5.6) return TEAL;
  return Math.round(w) % 5 === 0 ? OAK : SPRUCE;
}

/** The castles: cream walls with a row of windows to each floor. */
function castle(u: number, v: number, w: number): Kit {
  const floor = v > DECK.quarter - 0.6 ? DECK.quarter : DECK.main;
  const up = v - floor;
  if (up < 0.5) return TEAL;
  if (up > 1.4 && up < 3.6 && w < QUARTER - 1) {
    const at = w < STERN + 2 ? Math.round(u) : Math.round(w);
    return at % 3 === 0 ? OAK : GLASS;
  }
  return CREAM;
}

/** Her livery: dark rails, teal wales, cream topsides, spruce below. */
export const livery: Paint = (u, v, w) => {
  const under = sheer(w) - v;
  if (under < 1) return OAK;
  if (v < 0.5) return lower(v, w);
  if (w > QUARTER) return under < 2 ? TEAL : CREAM;
  return castle(u, v, w);
};

/** The copper shoe under her whole length, and the timber of her stem. */
function spine(u: number, v: number, w: number): boolean {
  if (Math.abs(u) > 0.9) return false;
  const low = keel(w);
  const shoe = w > STERN && w < BOW && v > low - 1.2 && v < low + 0.8;
  const stem =
    w > BOW - 2.5 && w < BOW + 1 && v > low - 1 && v < sheer(BOW) + 2;
  return shoe || stem;
}

/** The ship's planking, and the room inside it cleared. */
export function hull(
  ctx: BuildContext,
  pose: Pose,
  part: Part,
  paint: Paint = livery,
): void {
  for (const [x, y, z] of cellsIn(YARD)) {
    const [u, v, w] = toLocal(pose, x + 0.5, y + 0.5, z + 0.5);
    if (depthIn(u, v, w) > 0 && part(u, v, w)) ctx.set(x, y, z, ctx.AIR);
  }
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => {
      const deep = depthIn(u, v, w);
      return deep > 0 && deep < SKIN && part(u, v, w);
    },
    kit: paint,
  });
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => spine(u, v, w) && part(u, v, w),
    kit: (_u, v, w) => ({
      full: w > BOW - 2.5 && v > -4 ? "dark_oak_planks" : "waxed_cut_copper",
    }),
  });
}

/** A level sheet inside the ship: a deck, a floor, or a bulkhead. */
export function inner(
  ctx: BuildContext,
  pose: Pose,
  inside: Part,
  kit: Kit | Paint,
): void {
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => depthIn(u, v, w) > SKIN - 0.4 && inside(u, v, w),
    kit,
  });
}

const PALE = planks("oak");

/** Every deck she has, and the bulkheads under the breaks of the castles. */
export function decks(
  ctx: BuildContext,
  pose: Pose,
  part: Part,
  hatch: Part = () => false,
): void {
  const half = pose.pitch === undefined && pose.roll === undefined ? 0.5 : 0.6;
  const sheet = (v: number, floor: number): boolean =>
    Math.abs(v - floor + 1) < half;
  inner(
    ctx,
    pose,
    (u, v, w) => {
      if (!part(u, v, w) || hatch(u, v, w)) return false;
      if (sheet(v, DECK.main) || sheet(v, DECK.hold)) return true;
      if (w > FORE) return sheet(v, DECK.fore);
      if (w < POOP + 0.5 && sheet(v, DECK.poop)) return true;
      return w < QUARTER + 0.5 && sheet(v, DECK.quarter);
    },
    (u) => (Math.round(u) % 4 === 0 ? SPRUCE : PALE),
  );
  const walls: Part = (_u, v, w) =>
    (Math.abs(w - FORE) < half && v > -0.6 && v < DECK.fore - 0.5) ||
    (Math.abs(w - QUARTER) < half && v > -0.6 && v < DECK.quarter - 0.5) ||
    (Math.abs(w - POOP) < half &&
      v > DECK.quarter - 0.6 &&
      v < DECK.poop - 0.5);
  inner(ctx, pose, (u, v, w) => part(u, v, w) && walls(u, v, w), CREAM);
}

/** Ragged edge of a break across the ship, as a shift in `w`. */
export function jag(u: number, v: number): number {
  const a = Math.round(u * 1.3) * 7 + Math.round(v) * 3;
  return ((((a * 37) % 11) + 11) % 11) / 4 - 1.3;
}
