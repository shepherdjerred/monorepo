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

/** World facing of each side, for block states. */
export const FACING = {
  front: "south",
  back: "north",
  right: "east",
  left: "west",
} as const;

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
  /** Stair id for the edges, or one per height. */
  stairs: string | ((y: number) => string);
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
  const stones = (...entries: [string, number][]) => {
    const pick = mat.noise(entries, { scale: 3 });
    return (x: number, y: number, z: number) =>
      typeof pick === "string" ? pick : pick(x, y, z);
  };
  const crownTop = stones(
    ["smooth_stone", 4],
    ["andesite", 2],
    ["polished_andesite", 3],
  );
  const crownBody = stones(
    ["stone_bricks", 7],
    ["cracked_stone_bricks", 1],
    ["polished_andesite", 2],
  );
  const crownFoot = stones(["tuff_bricks", 6], ["stone_bricks", 2]);

  const m = {
    /** Crown: pale under the rock, darker the further down it hangs. */
    crown: (x: number, y: number, z: number) => {
      const blur = ctx.noise(x * 2 + y, z * 2 - y, { scale: 4, salt: 12 });
      const height = y - dy + blur * 6 - 3;
      if (height > -13) return crownTop(x, y, z);
      return (height > -24 ? crownBody : crownFoot)(x, y, z);
    },
    /** Gate, and the lower parts of the crown: mid grey. */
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
    /** Whole glass, for round windows and corners where panes would gape. */
    glassFull: mat.block("light_blue_stained_glass"),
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
      const id = typeof stairs === "string" ? stairs : stairs(y);
      if (edge && !has(x, y - 1, z)) {
        set(x, y, z, stair(id, INWARD[side], "top"));
      } else if (edge && !has(x, y + 1, z)) {
        set(x, y, z, stair(id, INWARD[side], "bottom"));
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
    const frame = options.frame ?? m.frame;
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
    dy,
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
