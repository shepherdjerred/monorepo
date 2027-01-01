/**
 * Shared vocabulary of the Inverted Keep: palette, offset pen, the common
 * spiral stair, upside-down windows and hanging battlements.
 *
 * Vertical grid: everything repeats every 8 blocks. A walking level is always
 * at `feet = 8n` (floor block at `8n - 1`), and the stair makes one turn per 8.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";

export type Part = (ctx: BuildContext, dy?: number) => void;
export const FACES = ["front", "right", "back", "left"] as const;

/** From a side back toward the axis. */
export const INWARD: Record<Dir, Dir> = {
  front: "back",
  back: "front",
  left: "right",
  right: "left",
};

/** World x/z of a point `depth` out from the axis and `u` along a face. */
export function onFace(face: Dir, u: number, depth: number): [number, number] {
  switch (face) {
    case "front":
      return [u, depth];
    case "back":
      return [-u, -depth];
    case "right":
      return [depth, -u];
    case "left":
      return [-depth, u];
  }
}

/** Octagon distance: a square with its corners cut by `cut`. */
export function oct(x: number, z: number): number {
  const a = Math.abs(x);
  const b = Math.abs(z);
  return Math.max(a, b, a + b - 7);
}
export function square(x: number, z: number): number {
  return Math.max(Math.abs(x), Math.abs(z));
}
/** The compass side a cell lies on, seen from (cx, cz). */
export function sideOf(x: number, z: number, cx = 0, cz = 0): Dir {
  const a = x - cx;
  const b = z - cz;
  if (Math.abs(a) > Math.abs(b)) return a > 0 ? "right" : "left";
  return b > 0 ? "front" : "back";
}

/** Inclusive box: x0, x1, y0, y1, z0, z1. */
type Bounds = readonly [number, number, number, number, number, number];
type SolidOptions = {
  material: Material;
  stairs: string;
  /** The axis the solid tapers toward; the keep's own axis by default. */
  centre?: readonly [number, number];
};
type LancetShape = { u: number; y0: number; y1: number; hw: number };
type LancetOptions = {
  outer: number;
  inner: number;
  glass?: Material;
  proud?: boolean;
  frame?: Material;
};

function each(b: Bounds, fn: (x: number, y: number, z: number) => void): void {
  const [x0, x1, y0, y1, z0, z1] = b;
  for (let y = y0; y <= y1; y += 1)
    for (let z = z0; z <= z1; z += 1)
      for (let x = x0; x <= x1; x += 1) fn(x, y, z);
}

function inLancet(shape: LancetShape, du: number, y: number): boolean {
  const { y0, y1, hw } = shape;
  return y >= y0 && y <= y1 && Math.abs(du) <= Math.min(hw, y - y0);
}
function besideLancet(shape: LancetShape, du: number, y: number): boolean {
  return (
    inLancet(shape, du - 1, y) ||
    inLancet(shape, du + 1, y) ||
    inLancet(shape, du, y + 1) ||
    inLancet(shape, du, y - 1)
  );
}

/** Merlon rhythm along a ring: three wide, two apart, centred on each face. */
function merlon(
  x: number,
  z: number,
  ring: number,
  diagonal: boolean,
): boolean {
  const a = Math.abs(x);
  const b = Math.abs(z);
  const u =
    diagonal && a < ring && b < ring
      ? Math.floor(Math.abs(a - b) / 2)
      : Math.min(a, b);
  return [0, 1, 4].includes(u % 5);
}

export function kit(ctx: BuildContext, dy = 0) {
  const { mat } = ctx;
  const set = (x: number, y: number, z: number, m: Material) => {
    ctx.set(x, y + dy, z, m);
  };
  const get = (x: number, y: number, z: number) => ctx.get(x, y + dy, z);
  const box = (b: Bounds, m: Material) => {
    each(b, (x, y, z) => {
      set(x, y, z, m);
    });
  };
  const air = ctx.AIR;

  const m = {
    /** Crown and gate: mid grey. */
    tuff: mat.noise(
      [
        ["tuff_bricks", 7],
        ["polished_tuff", 2],
        ["tuff", 2],
      ],
      { scale: 3 },
    ),
    /** Middle floors: darker. */
    deep: mat.noise(
      [
        ["deepslate_bricks", 7],
        ["cracked_deepslate_bricks", 1],
        ["polished_deepslate", 2],
      ],
      { scale: 3 },
    ),
    /** Tip: darkest. */
    black: mat.noise(
      [
        ["polished_blackstone_bricks", 7],
        ["cracked_polished_blackstone_bricks", 2],
        ["polished_blackstone", 1],
      ],
      { scale: 3 },
    ),
    roof: mat.noise(
      [
        ["deepslate_tiles", 6],
        ["cracked_deepslate_tiles", 1],
      ],
      { scale: 2 },
    ),
    /** Rough masonry that disappears into the rock. */
    grip: mat.noise(
      [
        ["cobbled_deepslate", 4],
        ["tuff", 4],
        ["tuff_bricks", 2],
        ["deepslate", 2],
      ],
      { scale: 3 },
    ),
    frame: mat.block("polished_tuff"),
    pale: mat.block("calcite"),
    dark: mat.block("polished_blackstone_bricks"),
    floor: mat.block("polished_deepslate"),
    glass: mat.block("light_blue_stained_glass_pane"),
    bars: mat.block("iron_bars"),
    chain: mat.block("iron_chain"),
    lamp: mat.block("soul_lantern"),
    lampHung: mat.block("soul_lantern", { hanging: "true" }),
  };

  const stair = (id: string, ascend: Dir, half: "top" | "bottom") =>
    mat.stairs(id, { ascend, half });

  /**
   * Fills a solid around (cx, cz) and turns the exposed lower and upper edges
   * into stairs, so tapers read as slopes and corbels instead of steps.
   */
  const solid = (
    b: Bounds,
    has: (x: number, y: number, z: number) => boolean,
    options: SolidOptions,
  ) => {
    const { material, stairs, centre = [0, 0] } = options;
    each(b, (x, y, z) => {
      if (!has(x, y, z)) return;
      const side = sideOf(x, z, centre[0], centre[1]);
      const [ox, oz] = onFace(side, 0, 1);
      const edge = !has(x + ox, y, z + oz) && has(x - ox, y, z - oz);
      if (edge && !has(x, y - 1, z)) {
        set(x, y, z, stair(stairs, INWARD[side], "top"));
      } else if (edge && !has(x, y + 1, z)) {
        set(x, y, z, stair(stairs, INWARD[side], "bottom"));
      } else {
        set(x, y, z, material);
      }
    });
  };

  /** A hanging lantern on `length` chains below the ceiling block at y + 1. */
  const pendant = (x: number, y: number, z: number, length: number) => {
    for (let i = 0; i < length; i += 1) set(x, y - i, z, m.chain);
    set(x, y - length, z, m.lampHung);
  };

  /**
   * An upside-down lancet through a wall: flat head, point at the bottom.
   * `outer` is the outer wall layer, `inner` the layer that carries the glass.
   */
  const lancet = (face: Dir, shape: LancetShape, options: LancetOptions) => {
    const { u, y0, y1, hw } = shape;
    const { outer, inner, proud = false } = options;
    const glass = options.glass ?? m.glass;
    const frame = options.frame ?? m.pale;
    const glaze = (du: number, y: number) => {
      for (let d = inner + 1; d <= outer; d += 1) {
        const [x, z] = onFace(face, u + du, d);
        set(x, y, z, air);
      }
      const [x, z] = onFace(face, u + du, inner);
      set(x, y, z, glass);
    };
    const surround = (du: number, y: number) => {
      for (const d of proud ? [outer + 1, outer] : [outer]) {
        const [x, z] = onFace(face, u + du, d);
        set(x, y, z, frame);
      }
    };
    for (let y = y0 - 1; y <= y1 + 1; y += 1) {
      for (let du = -hw - 1; du <= hw + 1; du += 1) {
        if (inLancet(shape, du, y)) glaze(du, y);
        else if (besideLancet(shape, du, y)) surround(du, y);
      }
    }
  };

  return {
    ctx,
    mat,
    set,
    get,
    each,
    box,
    air,
    m,
    stair,
    solid,
    pendant,
    lancet,
    merlon,
  };
}
export type Kit = ReturnType<typeof kit>;

/** Outer wall of a middle floor: splayed head, body, flared foot. */
function middleRadius(y: number): number {
  if (y >= -3) return 13;
  if (y >= -14) return 12;
  return y === -15 ? 13 : 14;
}

/**
 * The common body of a middle floor: octagonal walls (outer 12, inner room 10),
 * floor at -17, splayed head under the join ring and hanging battlements.
 */
export function middleShell(k: Kit): void {
  const { m } = k;
  k.solid(
    [-14, 14, -17, -2, -14, 14],
    (x, y, z) => oct(x, z) <= middleRadius(y) && (oct(x, z) > 10 || y === -17),
    { material: m.deep, stairs: "deepslate_brick_stairs" },
  );
  k.each([-10, 10, -16, -3, -10, 10], (x, y, z) => {
    if (oct(x, z) <= 10) k.set(x, y, z, k.air);
  });
  // The room brings its own ceiling, so lamps and piers hang from this part.
  k.each([-10, 10, -2, -2, -10, 10], (x, y, z) => {
    if (oct(x, z) > 10) return;
    const beam = Math.abs(x) === 3 || Math.abs(z) === 3 || oct(x, z) === 7;
    k.set(x, y, z, beam ? m.dark : m.floor);
  });
  // String course, then parapet and merlons hanging from the floor edge.
  k.each([-14, 14, -21, -16, -14, 14], (x, y, z) => {
    if (oct(x, z) !== 14) return;
    if (y === -17) k.set(x, y, z, m.pale);
    else if (y === -16) k.set(x, y, z, m.frame);
    else if (y === -18) k.set(x, y, z, m.deep);
    else if (k.merlon(x, z, 14, true))
      k.set(x, y, z, y === -19 ? m.frame : m.pale);
  });
  // Pilasters at the octagon corners run the whole height.
  for (const face of FACES) {
    for (const u of [-7, 7]) {
      const [x, z] = onFace(face, u, 13);
      k.box([x, x, -15, -2, z, z], m.frame);
      k.set(x, -8, z, m.pale);
    }
  }
}

/** Recessed slits on the four cut corners of a middle floor. */
export function cornerSlits(
  k: Kit,
  [y0, y1]: readonly [number, number],
  blocks: { filling: string; jamb: string },
): void {
  const { filling, jamb } = blocks;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const column = (a: number, b: number, from: number, to: number) =>
        [a * sx, a * sx, from, to, b * sz, b * sz] as const;
      for (const [a, b] of [
        [10, 9],
        [9, 10],
      ] as const) {
        k.box(column(a, b, y0, y1), k.air);
        k.box(column(a, b, y0 - 1, y0 - 1), jamb);
      }
      k.box(column(9, 9, y0, y1), filling);
      for (const [a, b] of [
        [11, 8],
        [8, 11],
      ] as const)
        k.box(column(a, b, y0, y1 + 1), jamb);
    }
  }
}

/** Room floor: dark field, tuff ring and pale compass lines. */
export function middleFloor(k: Kit, y = -17): void {
  const { m } = k;
  k.each([-10, 10, y, y, -10, 10], (x, cy, z) => {
    const d = oct(x, z);
    if (d > 10 || square(x, z) < 3) return;
    const a = Math.abs(x);
    const b = Math.abs(z);
    k.set(
      x,
      cy,
      z,
      d === 10 || square(x, z) === 3
        ? m.frame
        : a === b || (d === 7 && (a + b) % 2 === 0)
          ? m.pale
          : (x + z) % 2 === 0
            ? m.floor
            : "deepslate_tiles",
    );
  });
  k.box([-2, 2, y, y, -2, 2], k.air);
}
