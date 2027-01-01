/** Roofs as height fields, so that any two that meet form a clean valley. */
import type { Kit } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";

/** x0, z0, x1, z1: both corners are inside. */
export type Plot = readonly [x0: number, z0: number, x1: number, z1: number];

export type Roof = {
  /** Height of the outer surface at a real point, or -Infinity beyond it. */
  height: (px: number, pz: number) => number;
  /** True where the darker boards go: rims, ridges and ribs. */
  trim: (px: number, pz: number) => boolean;
  /** Used in place of the style's own roofing. */
  kit?: Kit;
  /** How far the surface reaches downwards. */
  thick: number;
};

const NONE = -Infinity;

type Span = { middle: number; half: number };
const span = (lo: number, hi: number): Span => ({
  middle: (lo + hi + 1) / 2,
  half: (hi - lo + 1) / 2,
});

export type Pitch = {
  eave: number;
  rise: number;
  /** Above 1 the slope steepens towards the ridge, like a tent. */
  power?: number;
  over?: number;
  thick?: number;
};

/** A ridged roof. `sway` lifts the ends of the ridge. */
export function gable(
  plot: Plot,
  spec: Pitch & { ridge: "x" | "z"; sway?: number; verge?: number },
): Roof {
  const { ridge, eave, rise, power = 1, sway = 0, over = 1, verge = 1 } = spec;
  const [x0, z0, x1, z1] = plot;
  const along = ridge === "x" ? span(x0, x1) : span(z0, z1);
  const across = ridge === "x" ? span(z0, z1) : span(x0, x1);
  const local = (px: number, pz: number): readonly [number, number] => {
    const [l, a] = ridge === "x" ? [px, pz] : [pz, px];
    return [Math.abs(l - along.middle), Math.abs(a - across.middle)];
  };
  return {
    thick: spec.thick ?? 1.5,
    height: (px, pz) => {
      const [l, a] = local(px, pz);
      if (a > across.half + over || l > along.half + verge) return NONE;
      if (a > across.half) return eave - (a - across.half) * 0.4;
      const t = 1 - a / across.half;
      const lift = sway * (l / along.half) ** 3;
      return eave + (rise + lift) * t ** power;
    },
    trim: (px, pz) => {
      const [l, a] = local(px, pz);
      return l > along.half + verge - 1 || a < 0.6;
    },
  };
}

/** A tent on an octagon or a square, with a rib down the middle of each side. */
export function cone(plot: Plot, spec: Pitch & { square?: boolean }): Roof {
  const { eave, rise, power = 1, over = 1 } = spec;
  const [x0, z0, x1, z1] = plot;
  const a = span(x0, x1);
  const b = span(z0, z1);
  const radius = (px: number, pz: number): number => {
    const dx = Math.abs(px - a.middle);
    const dz = Math.abs(pz - b.middle);
    return Math.max(dx, dz, spec.square === true ? 0 : (dx + dz) * 0.72);
  };
  return {
    thick: spec.thick ?? 1.5,
    height: (px, pz) => {
      const r = radius(px, pz);
      if (r > a.half + over) return NONE;
      if (r > a.half) return eave - (r - a.half) * 0.4;
      return eave + rise * (1 - r / a.half) ** power;
    },
    trim: (px, pz) => {
      const dx = Math.abs(px - a.middle);
      const dz = Math.abs(pz - b.middle);
      const rib = Math.min(dx, dz) < 0.6;
      return rib || radius(px, pz) > a.half + over - 1;
    },
  };
}

/** One slope, climbing towards `high`; `round` cuts it to a circle. */
export function wedge(
  plot: Plot,
  spec: {
    high: Dir;
    from: number;
    to: number;
    over?: number;
    round?: boolean;
    thick?: number;
  },
): Roof {
  const { high, from, to, over = 1, round = false } = spec;
  const [x0, z0, x1, z1] = plot;
  const a = span(x0, x1);
  const b = span(z0, z1);
  const slopesOnX = high === "left" || high === "right";
  const sign = high === "right" || high === "front" ? 1 : -1;
  const length = slopesOnX ? a : b;
  /** How far inside the rim a point is. */
  const inside = (px: number, pz: number): number => {
    const dx = Math.abs(px - a.middle);
    const dz = Math.abs(pz - b.middle);
    return round
      ? a.half + over - Math.hypot(dx, dz)
      : Math.min(a.half + over - dx, b.half + over - dz);
  };
  return {
    thick: spec.thick ?? 1.3,
    height: (px, pz) => {
      if (inside(px, pz) < 0) return NONE;
      const p = slopesOnX ? px : pz;
      const t = (sign * (p - length.middle)) / length.half;
      return from + ((to - from) * (t + 1)) / 2;
    },
    trim: (px, pz) => inside(px, pz) < 1,
  };
}

/** A level roof inside its own walls. */
export function flat(plot: Plot, top: number): Roof {
  const [x0, z0, x1, z1] = plot;
  const inside = (px: number, pz: number): boolean =>
    px > x0 && px < x1 + 1 && pz > z0 && pz < z1 + 1;
  return {
    thick: 1,
    height: (px, pz) => (inside(px, pz) ? top : NONE),
    trim: () => false,
  };
}

/** A dome standing at `base`, `tall` times as high as it is wide. */
export function dome(spec: {
  x: number;
  z: number;
  r: number;
  base: number;
  tall?: number;
  kit: Kit;
}): Roof {
  const { x, z, r, base, tall = 1 } = spec;
  return {
    thick: 2.5,
    kit: spec.kit,
    height: (px, pz) => {
      const d = Math.hypot(px - x - 0.5, pz - z - 0.5);
      return d > r ? NONE : base + tall * Math.sqrt(r * r - d * d);
    },
    trim: () => false,
  };
}
