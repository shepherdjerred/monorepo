/** Shapes shared by the Skyport parts. */
import {
  cellsIn,
  fitSolid,
  type Kit,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

type Point = readonly [along: number, y: number];

/** A square-cut beam in the plane of one axis and y, from one point to another. */
function beam(from: Point, to: Point, radius: number) {
  const [a0, y0] = from;
  const [a1, y1] = to;
  const length = Math.hypot(a1 - a0, y1 - y0);
  const ua = (a1 - a0) / length;
  const uy = (y1 - y0) / length;
  return {
    min: [
      Math.floor(Math.min(a0, a1) - 1),
      Math.floor(Math.min(y0, y1) - 1),
    ] as const,
    max: [
      Math.ceil(Math.max(a0, a1) + 1),
      Math.ceil(Math.max(y0, y1) + 1),
    ] as const,
    has: (a: number, y: number): boolean => {
      const along = (a - a0) * ua + (y - y0) * uy;
      const off = Math.abs((a - a0) * uy - (y - y0) * ua);
      return along >= 0 && along <= length && off <= radius;
    },
  };
}

/** A beam one block wide in x, between two [z, y] points. */
export function strut(
  ctx: BuildContext,
  spec: { x: number; from: Point; to: Point; kit: Kit; radius: number },
): void {
  const { min, max, has } = beam(spec.from, spec.to, spec.radius);
  fitSolid(ctx, {
    bounds: [spec.x, min[1], min[0], spec.x, max[1], max[0]],
    inside: (_x, y, z) => has(z, y),
    kit: spec.kit,
  });
}

/** A beam one block deep in z, between two [x, y] points. */
export function brace(
  ctx: BuildContext,
  spec: { z: number; from: Point; to: Point; kit: Kit; radius: number },
): void {
  const { min, max, has } = beam(spec.from, spec.to, spec.radius);
  fitSolid(ctx, {
    bounds: [min[0], min[1], spec.z, max[0], max[1], spec.z],
    inside: (x, y) => has(x, y),
    kit: spec.kit,
  });
}

/** A sagging chain between two [z, y] points; every link touches the next. */
export function swag(
  ctx: BuildContext,
  spec: { x: number; from: Point; to: Point; sag: number; chain: string },
): void {
  const { x, sag, chain } = spec;
  const [az, ay] = spec.from;
  const [bz, by] = spec.to;
  const step = Math.sign(bz - az);
  const span = Math.abs(bz - az);
  let y = ay;
  for (let i = 0; i <= span; i += 1) {
    const t = i / span;
    const next = Math.round(ay + (by - ay) * t - sag * 4 * t * (1 - t));
    const z = az + i * step;
    for (let v = y; v !== next; v += Math.sign(next - v)) {
      ctx.set(x, v, z, ctx.mat.axis(chain, "y"));
    }
    ctx.set(x, next, z, ctx.mat.axis(chain, y === next ? "z" : "y"));
    y = next;
  }
}

/** An open waxed copper door; `facing` is the way it opens. */
export function copperDoor(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  facing: "north" | "west",
  hinge: "left" | "right" = "left",
): void {
  for (const [dy, half] of [
    [0, "lower"],
    [1, "upper"],
  ] as const)
    ctx.set(
      x,
      y + dy,
      z,
      ctx.mat.block("waxed_oxidized_copper_door", {
        facing,
        half,
        hinge,
        open: "true",
      }),
    );
}

/** Copper, always waxed so it never changes colour. */
export function copper(ctx: BuildContext) {
  const pickStage = (x: number, y: number, z: number): string =>
    ctx.noise(x + y * 0.7, z - y * 0.9, { scale: 5, salt: 7 }) > 0.66
      ? "waxed_weathered"
      : "waxed_oxidized";
  return {
    roof: {
      full: (x: number, y: number, z: number) =>
        ctx.mat.block(`${pickStage(x, y, z)}_cut_copper`),
      stairs: (x: number, y: number, z: number) =>
        `${pickStage(x, y, z)}_cut_copper_stairs`,
      slab: (x: number, y: number, z: number) =>
        `${pickStage(x, y, z)}_cut_copper_slab`,
    } satisfies Kit,
    chain: "waxed_oxidized_copper_chain",
  };
}

export function wood(ctx: BuildContext, name: string): Kit {
  return {
    full: ctx.mat.block(`${name}_planks`),
    stairs: `${name}_stairs`,
    slab: `${name}_slab`,
  };
}

/**
 * A roof shaped like an upturned hull, the Skywrights' signature: bulging
 * sides, a proud keel beam, and stems that curl up at both gables.
 * `span` is the half width from the centre line to the eave's outer edge.
 */
export type HullRoof = {
  ridge: "x" | "z";
  /** Centre line, as the real coordinate across the ridge (cell centre = +0.5). */
  centre: number;
  span: number;
  from: number;
  to: number;
  y: number;
  rise: number;
  roof: Kit;
  rib: Kit;
  ribsAt: readonly number[];
  keel: string;
  /** Gable planes to close, and what with. */
  gables?: readonly number[];
  gable?: Material;
  /** Half width of the closed gable. */
  gableSpan?: number;
  curve?: number;
  stems?: readonly ("from" | "to")[];
};

/** Inside the upturned hull at `u` off the centre line and `v` above the eave. */
type Section = (u: number, v: number, inset: number) => boolean;

export function hullRoof(ctx: BuildContext, spec: HullRoof): void {
  const { centre, span, rise, from, to, y: base } = spec;
  const curve = spec.curve ?? 1.7;
  const section: Section = (u, v, inset) => {
    const s = span - inset;
    return u < s && v < (rise - inset) * (1 - (u / s) ** curve);
  };
  const along = (x: number, z: number): number => (spec.ridge === "x" ? x : z);
  const across = (x: number, z: number): number => (spec.ridge === "x" ? z : x);
  fitSolid(ctx, {
    bounds: roofBox(spec, from, to, rise + 1),
    inside: (x, y, z) => {
      const u = Math.abs(across(x, z) - centre);
      const v = y - base;
      return v >= 0 && section(u, v, 0) && !section(u, v, 1.25);
    },
    kit: (x, _y, z) =>
      spec.ribsAt.includes(along(x, z)) ? spec.rib : spec.roof,
  });
  closeGables(ctx, spec, section);
  keel(ctx, spec);
}

/** The roof's bounding box between two planes along the ridge. */
function roofBox(
  spec: HullRoof,
  from: number,
  to: number,
  height: number,
): Bounds {
  const lo = Math.floor(spec.centre - spec.span);
  const hi = Math.ceil(spec.centre + spec.span);
  const top = spec.y + height;
  return spec.ridge === "x"
    ? [from, spec.y, lo, to, top, hi]
    : [lo, spec.y, from, hi, top, to];
}

function closeGables(
  ctx: BuildContext,
  spec: HullRoof,
  section: Section,
): void {
  const { gable, y: base, centre } = spec;
  if (gable === undefined) return;
  const half = spec.gableSpan ?? spec.span - 1.5;
  for (const plane of spec.gables ?? [])
    for (const [x, y, z] of cellsIn(roofBox(spec, plane, plane, spec.rise))) {
      const u = Math.abs((spec.ridge === "x" ? z : x) + 0.5 - centre);
      if (
        u < half &&
        section(u, y + 0.5 - base, 0.6) &&
        ctx.get(x, y, z) === ctx.KEEP
      )
        ctx.set(x, y, z, gable);
    }
}

/** A log on the crown, curling up past each stem. */
function keel(ctx: BuildContext, spec: HullRoof): void {
  const { from, to, ridge } = spec;
  const mid = Math.floor(spec.centre);
  const at = (t: number, y: number, axis: "x" | "y" | "z"): void => {
    const log = ctx.mat.axis(spec.keel, axis);
    if (ridge === "x") ctx.set(t, y, mid, log);
    else ctx.set(mid, y, t, log);
  };
  const crown = spec.y + spec.rise;
  for (let t = from; t <= to; t += 1) at(t, crown, ridge);
  for (const end of spec.stems ?? ["from", "to"]) {
    const [tip, out] = end === "from" ? [from, -1] : [to, 1];
    at(tip - out, crown + 1, ridge);
    at(tip, crown + 1, ridge);
    at(tip + out, crown + 1, ridge);
    at(tip + out, crown + 2, "y");
    at(tip + 2 * out, crown + 2, ridge);
    at(tip + 2 * out, crown + 3, "y");
  }
}

/** A round copper-ringed porthole in a wall plane. `plane` is fixed on `axis`. */
export function porthole(
  ctx: BuildContext,
  spec: {
    axis: "x" | "z";
    plane: number;
    at: number;
    y: number;
    radius: number;
    ring: string;
    glass: string;
  },
): void {
  const r = spec.radius;
  for (let a = -r; a <= r; a += 1) {
    for (let b = -r; b <= r; b += 1) {
      const d = Math.hypot(a, b);
      if (d > r + 0.3) continue;
      const mat = d > r - 0.7 ? spec.ring : spec.glass;
      if (spec.axis === "z") ctx.set(spec.at + a, spec.y + b, spec.plane, mat);
      else ctx.set(spec.plane, spec.y + b, spec.at + a, mat);
    }
  }
}
