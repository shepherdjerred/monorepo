/**
 * How the titan is shaped: every part of the body is a tapered limb between two
 * points, with a rounded, box-like section. Rooms are limbs too, cut out again.
 */
import {
  stand,
  type Stand,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

export type Point = readonly [x: number, y: number, z: number];
export type Part = (ctx: BuildContext, lift?: number) => void;
export type Reach = readonly [low: number, high: number];

export type Limb = {
  from: Point;
  to: Point;
  /** Half width and half depth, by distance along the limb in blocks. */
  size: (along: number, length: number) => readonly [number, number];
  /** 2 is round, higher is boxier. */
  power?: number;
};

/** Where a cell sits in a limb. `edge` is 0 on the axis and 1 on the skin. */
export type Spot = {
  at: Point;
  along: number;
  length: number;
  across: number;
  deep: number;
  edge: number;
};

function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Direction, length, and the sideways and forward axes of a limb. */
function axes({ from, to }: Limb) {
  const way: Point = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(...way);
  const d: Point = [way[0] / length, way[1] / length, way[2] / length];
  const flat = Math.hypot(1 - d[0] * d[0], d[0] * d[1], d[0] * d[2]);
  // A limb that runs sideways has no sideways axis of its own: use up.
  const u: Point =
    flat < 1e-6
      ? [0, 1, 0]
      : [
          (1 - d[0] * d[0]) / flat,
          (-d[0] * d[1]) / flat,
          (-d[0] * d[2]) / flat,
        ];
  const v: Point = [
    u[1] * d[2] - u[2] * d[1],
    u[2] * d[0] - u[0] * d[2],
    u[0] * d[1] - u[1] * d[0],
  ];
  return { d, u, v, length };
}

/** A test for one limb: the spot of a cell in it, or null outside. */
export function probe(limb: Limb): (at: Point) => Spot | null {
  const { d, u, v, length } = axes(limb);
  const power = limb.power ?? 2.6;
  return (at) => {
    const off: Point = [
      at[0] - limb.from[0],
      at[1] - limb.from[1],
      at[2] - limb.from[2],
    ];
    const along = dot(off, d);
    if (along < -0.5 || along > length + 0.5) return null;
    const [wide, thick] = limb.size(along, length);
    const across = dot(off, u);
    const deep = dot(off, v);
    const edge =
      ((Math.abs(across) / wide) ** power +
        (Math.abs(deep) / thick) ** power) **
      (1 / power);
    return edge > 1 ? null : { at, along, length, across, deep, edge };
  };
}

/** True where any of the limbs is. */
export function holds(limbs: readonly Limb[]): (at: Point) => boolean {
  const tests = limbs.map((limb) => probe(limb));
  return (at) => tests.some((test) => test(at) !== null);
}

/** Visits every cell of a limb. */
export function each(limb: Limb, visit: (spot: Spot) => void): void {
  const test = probe(limb);
  const { length } = axes(limb);
  let reach = 0;
  for (let s = 0; s <= length; s += 1)
    reach = Math.max(reach, ...limb.size(s, length));
  const low = [0, 1, 2].map((i) =>
    Math.floor(Math.min(limb.from[i] ?? 0, limb.to[i] ?? 0) - reach - 1),
  );
  const high = [0, 1, 2].map((i) =>
    Math.ceil(Math.max(limb.from[i] ?? 0, limb.to[i] ?? 0) + reach + 1),
  );
  const [x0 = 0, y0 = 0, z0 = 0] = low;
  const [x1 = 0, y1 = 0, z1 = 0] = high;
  cells([x0, x1], [y0, y1], [z0, z1], (at) => {
    const spot = test(at);
    if (spot !== null) visit(spot);
  });
}

/** Visits every cell of a box. */
export function cells(
  xs: Reach,
  ys: Reach,
  zs: Reach,
  visit: (at: Point) => void,
): void {
  const wide = xs[1] - xs[0] + 1;
  const deep = zs[1] - zs[0] + 1;
  const count = wide * deep;
  for (let y = ys[0]; y <= ys[1]; y += 1)
    for (let i = 0; i < count; i += 1)
      visit([xs[0] + (i % wide), y, zs[0] + Math.floor(i / wide)]);
}

/** A lit plate in the floor, as in the Storm Spire: whoever stands on it is safe. */
const SAFE = "waxed_copper_bulb[lit=true]";

/** Writes into the world at the height where this part of the body goes. */
export class Forge {
  constructor(
    readonly ctx: BuildContext,
    readonly lift = 0,
    /** Cells that belong to another part: this one never writes them. */
    readonly spare: (at: Point) => boolean = () => false,
  ) {}

  set(at: Point, what: Material): void {
    if (this.spare(at)) return;
    const [x, y, z] = at;
    const made = typeof what === "string" ? this.ctx.mat.block(what) : what;
    this.ctx.set(x, y + this.lift, z, made);
  }

  /** True where nothing has been written yet. */
  bare([x, y, z]: Point): boolean {
    return this.ctx.get(x, y + this.lift, z) === this.ctx.KEEP;
  }

  box(xs: Reach, ys: Reach, zs: Reach, what: Material): void {
    cells(xs, ys, zs, (at) => {
      this.set(at, what);
    });
  }

  hollow(xs: Reach, ys: Reach, zs: Reach): void {
    this.box(xs, ys, zs, this.ctx.AIR);
  }

  /** Casts a limb; a null material leaves the cell alone. */
  cast(limb: Limb, paint: (spot: Spot) => Material | null): void {
    each(limb, (spot) => {
      const what = paint(spot);
      if (what !== null) this.set(spot.at, what);
    });
  }

  /** Names where somebody stands, once the part is finished. */
  spots(...at: readonly Stand[]): void {
    stand(
      this.ctx,
      at.map(([name, x, y, z]): Stand => [name, x, y + this.lift, z]),
    );
  }

  /** A room where ice falls: the cells it falls on, and a plate that is safe. */
  icy(safe: Point, under: readonly Point[]): void {
    this.set([safe[0], safe[1] - 1, safe[2]], SAFE);
    this.spots(
      ["rod", ...safe],
      ...under.map((at): Stand => ["strike", ...at]),
    );
  }

  /** Smooth noise that does not depend on the height the part is mounted at. */
  grain([x, y, z]: Point, scale: number, salt = 0): number {
    const { ctx } = this;
    return ctx.noise(x + y * 0.7 + 200, z - y * 0.6 + 200, {
      scale,
      salt,
      octaves: 2,
    });
  }
}
