/** Directions, and walls seen as a flat sheet: along, up and out. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";

export type Cell = readonly [x: number, y: number, z: number];

export const SIDES = ["front", "back", "left", "right"] as const;

export const OUT: Record<Dir, readonly [dx: number, dz: number]> = {
  front: [0, 1],
  back: [0, -1],
  left: [-1, 0],
  right: [1, 0],
};

export const BEHIND: Record<Dir, Dir> = {
  front: "back",
  back: "front",
  left: "right",
  right: "left",
};

/** Increasing `u` runs left to right for someone looking at the wall. */
const ALONG: Record<Dir, Dir> = {
  front: "right",
  right: "back",
  back: "left",
  left: "front",
};

/** A sheet facing `dir`, with its (0, 0, 0) at (x, y, z). */
export class Sheet {
  constructor(
    readonly origin: Cell,
    readonly dir: Dir,
  ) {}

  /** `u` cells along, `v` up and `out` towards `dir`. */
  at(u: number, v: number, out: number): Cell {
    const [x, y, z] = this.origin;
    const [ax, az] = OUT[ALONG[this.dir]];
    const [ox, oz] = OUT[this.dir];
    return [x + ax * u + ox * out, y + v, z + az * u + oz * out];
  }

  /** The direction of increasing `u`. */
  get along(): Dir {
    return ALONG[this.dir];
  }

  /** The horizontal axis the sheet runs on. */
  get axis(): "x" | "z" {
    return this.dir === "front" || this.dir === "back" ? "x" : "z";
  }
}

export const keyOf = (x: number, z: number): string =>
  `${x.toString()},${z.toString()}`;

/** Fills a column from `from` up to, but not including, `to`. */
export function stack(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  [from, to]: readonly [from: number, to: number],
  block: Material,
): void {
  for (let y = from; y < to; y += 1) ctx.set(x, y, z, block);
}
