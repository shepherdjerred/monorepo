/** Masts, yards, fins and the gas bag's frame, set in the ship's own axes. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  fitPosed,
  toLocal,
  type Cell,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { BOW, depthIn, keel, STERN, YARD, type Part } from "./ship.ts";

const spin = (a: number, b: number, degrees: number): [number, number] => {
  const r = (degrees * Math.PI) / 180;
  return [a * Math.cos(r) - b * Math.sin(r), a * Math.sin(r) + b * Math.cos(r)];
};

/** A point of the ship as a cell of the world. */
export function toWorld(pose: Pose, [u, v, w]: Cell): [number, number, number] {
  const [u1, v1] = spin(u, v, pose.roll ?? 0);
  const [y, w1] = spin(v1, w, pose.pitch ?? 0);
  const [x, z] = spin(u1, w1, -(pose.yaw ?? 0));
  const [cx, cy, cz] = pose.at;
  return [Math.round(x + cx), Math.round(y + cy), Math.round(z + cz)];
}

export const inYard = ([x, y, z]: Cell): boolean =>
  x >= YARD[0] &&
  y >= YARD[1] &&
  z >= YARD[2] &&
  x <= YARD[3] &&
  y <= YARD[4] &&
  z <= YARD[5];

/** A spar between two points of the ship. */
export function spar(
  ctx: BuildContext,
  pose: Pose,
  [from, to]: readonly [Cell, Cell],
  wood: string,
): void {
  const ends = [toWorld(pose, from), toWorld(pose, to)] as const;
  if (ends.every((end) => inYard(end))) beam(ctx, ends[0], ends[1], wood);
}

/** A round pole two blocks thick: the lower masts. */
export function pole(
  ctx: BuildContext,
  pose: Pose,
  at: { w: number; from: number; to: number; r: number },
  wood: string,
): void {
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) =>
      Math.hypot(u, w - at.w) < at.r && v > at.from && v < at.to,
    kit: { full: wood },
  });
}

export type Mast = {
  w: number;
  /** Where it stands, and where it ends or has snapped. */
  from: number;
  to: number;
  yards: readonly (readonly [v: number, half: number])[];
  /** Height of the lookout's basket, if she still has it. */
  nest?: number;
};

export function mast(
  ctx: BuildContext,
  pose: Pose,
  m: Mast,
  wood = "dark_oak_wood",
): void {
  pole(ctx, pose, { w: m.w, from: m.from, to: m.to, r: 1.05 }, wood);
  for (const [v, half] of m.yards)
    spar(
      ctx,
      pose,
      [
        [-half, v, m.w + 1],
        [half, v, m.w + 1],
      ],
      wood,
    );
  const nest = m.nest;
  if (nest === undefined) return;
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => {
      const r = Math.hypot(u, w - m.w);
      const floor = Math.abs(v - nest) < 0.6 && r < 2.9;
      return floor || (r > 1.9 && r < 2.9 && v >= nest && v < nest + 1.6);
    },
    kit: { full: "waxed_oxidized_cut_copper" },
  });
}

/** A sail hung from a yard, its foot torn to rags. */
export function sail(
  ctx: BuildContext,
  pose: Pose,
  at: { w: number; top: number; drop: number; half: number },
  cloth: (u: number, down: number) => Material,
): void {
  for (const [x, y, z] of cellsIn(YARD)) {
    const [u, v, w] = toLocal(pose, x + 0.5, y + 0.5, z + 0.5);
    const down = at.top - v;
    const belly = 1.3 * Math.sin((Math.PI * down) / (at.drop + 2));
    if (Math.abs(w - at.w - 1.4 - belly) > 0.75 || down < 0.4) continue;
    const rag = at.drop - 2.5 + 2.5 * Math.sin(u * 1.9 + at.w);
    const wide = Math.abs(u) < at.half - 0.15 * down;
    if (wide && down < rag && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, cloth(Math.round(u), Math.round(down)));
  }
}

/** The rudder, and the wings at the tail, clear of the rooms inside. */
const inFin: Part = (u, v, w) => {
  const aft = STERN - w;
  const rudder =
    Math.abs(u) < 0.6 && aft > -1.5 && aft < 4 && v > keel(STERN) - 4 && v < 3;
  const reach = Math.abs(u) - 4.5;
  const wing =
    Math.abs(v - 2 - reach * 0.3) < 0.6 &&
    reach > 0 &&
    reach < 8 &&
    w > STERN - 2 - reach * 0.5 &&
    w < STERN + 7 - reach * 0.7;
  return rudder || (wing && depthIn(u, v, w) < 0.3);
};

/** Bowsprit, rudder, and the two great tail fins that steered her. */
export function outboard(
  ctx: BuildContext,
  pose: Pose,
  part: Part,
  wood = "dark_oak_wood",
): void {
  if (part(0, 5, BOW))
    spar(
      ctx,
      pose,
      [
        [0, 6, BOW - 1],
        [0, 11, BOW + 7],
      ],
      wood,
    );
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => inFin(u, v, w) && part(u, v, w),
    kit: (u, v, w) => {
      const rib = Math.round(Math.abs(u)) % 4 === 0 && Math.abs(u) > 1;
      if (rib || (Math.abs(u) < 1 && Math.round(v) % 4 === 0))
        return { full: "dark_oak_planks" };
      return { full: w < STERN ? "orange_wool" : "white_wool" };
    },
  });
}
