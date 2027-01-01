/**
 * The lost skyship, sister of the one at the Skyport: her lines, planking,
 * decks and cabin in her own right (u), up (v) and front (w). Cell 0,0,0 is the
 * first air over the main deck, amidships. A wreck is this ship in some pose.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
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
export const YARD: Bounds = [-20, -6, -20, 20, 31, 20];

export const STERN = -15;
export const BOW = 17;
const KEEL = -8.5;
/** The captain's cabin, under the quarterdeck. */
export const CABIN = { from: -14, to: -6, roof: 4 };

/** Top of the bulwark: high over the cabin, and swept up at the bow. */
export function sheer(w: number): number {
  if (w < CABIN.to + 0.5) return CABIN.roof + 1.5;
  return 1.5 + 3.5 * Math.max(0, w / BOW) ** 2;
}

/** Half breadth at a height and a station, or -1 outside the ship. */
export function beamAt(v: number, w: number): number {
  const rise = (v - KEEL) / (sheer(w) - KEEL);
  if (rise <= 0 || rise > 1) return -1;
  const sunk = 1 - rise;
  const stem = BOW - 6.5 * sunk ** 1.5;
  const post = STERN + 3.5 * sunk ** 1.5;
  if (w > stem || w < post) return -1;
  const ahead = w > -1;
  const t = ahead ? (w + 1) / (stem + 1) : (w + 1) / (post + 1);
  const plan = ahead ? 1 - t ** 2.6 : 1 - 0.36 * t ** 2;
  return 6 * plan * rise ** 0.4;
}

/** How far inside the planking a point is; negative outside the ship. */
export function depthIn(u: number, v: number, w: number): number {
  const side = beamAt(v, w) - Math.abs(u);
  // Under the keel and past the ends the planking closes the shape off.
  for (const inset of [0.6, 1.3])
    for (const at of [
      beamAt(v - inset, w),
      beamAt(Math.min(v, sheer(w + inset) - 0.1), w + inset),
      beamAt(Math.min(v, sheer(w - inset) - 0.1), w - inset),
    ])
      if (at < Math.abs(u)) return Math.min(side, inset - 0.6);
  return side;
}

const SKIN = 1.25;

/** Which part of the ship this piece of wreck is. */
export type Part = (u: number, v: number, w: number) => boolean;

const OAK = planks("dark_oak");
const SPRUCE = planks("spruce");
const TEAL = cutCopper("waxed_oxidized");
const CREAM: Kit = {
  full: "smooth_quartz",
  stairs: "smooth_quartz_stairs",
  slab: "smooth_quartz_slab",
};
const FRAMES = new Set([-11, -6, -1, 4, 9, 13]);

/** The livery: an oak rail, teal and cream strakes, and spruce going to oak. */
function strake(u: number, v: number, w: number): Kit {
  const line = w < CABIN.to + 0.5 ? CABIN.roof + 1 : sheer(w);
  const under = line - v;
  const [cu, cv, cw] = [Math.round(u), Math.round(v), Math.round(w)];
  if (under < 1) return OAK;
  if (under < 2.1) return TEAL;
  if (w < CABIN.to && cv >= 1 && cv <= 2) return cabinLight(cu, cw);
  if (w < CABIN.to ? cv === 0 || cv === -1 : under < 3.2) return CREAM;
  if (v < -5.5 || FRAMES.has(cw)) return OAK;
  return SPRUCE;
}

/** Posts and glass along the cabin's sides and across the stern. */
function cabinLight(u: number, w: number): Kit {
  const post = w <= STERN + 1 ? u % 2 === 0 : w % 3 === 0;
  return post ? OAK : { full: "glass" };
}

/** The copper shoe under her whole length. */
const onKeel = (v: number, w: number): boolean =>
  v > KEEL - 0.9 && v < KEEL + 1 && beamAt(KEEL + 1.2, w) > 0;

/** The timber that closes the bow. */
const onStem = (v: number, w: number): boolean =>
  w > 5 && v < sheer(w) && beamAt(v, w) < 0.8 && beamAt(v, w - 1.5) > 0;

/** The ship's planking, and the room inside it cleared. */
export function hull(ctx: BuildContext, pose: Pose, part: Part): void {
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
    kit: strake,
  });
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) =>
      Math.abs(u) < 0.6 && part(u, v, w) && (onKeel(v, w) || onStem(v, w)),
    kit: (_u, v) => ({
      full: v < -7 ? "waxed_cut_copper" : "dark_oak_log[axis=y]",
    }),
  });
}

/** A level sheet inside the ship: a deck, the hold's floor, or a bulkhead. */
export function inner(
  ctx: BuildContext,
  pose: Pose,
  inside: Part,
  kit: Kit | ((u: number, v: number, w: number) => Kit),
): void {
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => depthIn(u, v, w) > SKIN - 0.4 && inside(u, v, w),
    kit,
  });
}

/** Main deck, hold floor, and the cabin's roof. */
export function decks(ctx: BuildContext, pose: Pose, part: Part): void {
  const half = pose.pitch === undefined && pose.roll === undefined ? 0.5 : 0.6;
  const level = (v: number, at: number): boolean => Math.abs(v - at) < half;
  inner(
    ctx,
    pose,
    (u, v, w) => {
      const hatch = w > 0.5 && w < 4.5 && Math.abs(u) < 1.5;
      return part(u, v, w) && level(v, -1) && !hatch;
    },
    (u) => (Math.round(u) % 4 === 0 ? OAK : SPRUCE),
  );
  inner(ctx, pose, (u, v, w) => part(u, v, w) && v < -5.5, OAK);
  inner(
    ctx,
    pose,
    (u, v, w) => part(u, v, w) && level(v, CABIN.roof) && w < CABIN.to + 0.5,
    SPRUCE,
  );
}

/** Ragged edge of a break across the ship, as a shift in `w`. */
export function jag(u: number, v: number): number {
  const a = Math.round(u * 1.3) * 7 + Math.round(v) * 3;
  return ((((a * 37) % 11) + 11) % 11) / 4 - 1.3;
}

const turn = (a: number, b: number, degrees: number): [number, number] => {
  const r = (degrees * Math.PI) / 180;
  return [a * Math.cos(r) - b * Math.sin(r), a * Math.sin(r) + b * Math.cos(r)];
};

/** A cell of the ship as a cell of the world. */
export function toWorld(
  pose: Pose,
  [u, v, w]: readonly [u: number, v: number, w: number],
): [x: number, y: number, z: number] {
  let best: [number, number, number] = [0, 0, 0];
  let least = Infinity;
  const [u1, v1] = turn(u, v, pose.roll ?? 0);
  const [y, w1] = turn(v1, w, pose.pitch ?? 0);
  const [x, z] = turn(u1, w1, -(pose.yaw ?? 0));
  const [cx, cy, cz] = [x, y, z].map((n, i) =>
    Math.round(n + (pose.at[i] ?? 0)),
  );
  for (const [px, py, pz] of cellsIn([
    (cx ?? 0) - 1,
    (cy ?? 0) - 1,
    (cz ?? 0) - 1,
    (cx ?? 0) + 1,
    (cy ?? 0) + 1,
    (cz ?? 0) + 1,
  ])) {
    const [a, b, c] = toLocal(pose, px + 0.5, py + 0.5, pz + 0.5);
    const off = Math.hypot(a - u, b - v, c - w);
    if (off >= least) continue;
    least = off;
    best = [px, py, pz];
  }
  return best;
}

/** True where nothing has been built. */
export function bare(
  ctx: BuildContext,
  x: number,
  y: number,
  z: number,
): boolean {
  const state = ctx.get(x, y, z);
  return state === ctx.KEEP || state === ctx.AIR;
}

/** Sets a block only where there is room. */
export function stow(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  block: Material,
): void {
  if (bare(ctx, x, y, z)) ctx.set(x, y, z, block);
}
