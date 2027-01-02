/**
 * How the observatory is made: a region and a rule that names the block for
 * each cell, or null to leave it. All parts share the coordinates of the whole.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";

/** A cell, with its distance from the axis and its bearing (0 is the front). */
export type Cell = {
  x: number;
  y: number;
  z: number;
  r: number;
  bearing: number;
};
export type Rule = (cell: Cell) => string | null;
export type Region = {
  x: readonly [number, number];
  y: readonly [number, number];
  z: readonly [number, number];
};
export type Brush = {
  paint: (region: Region, rule: Rule) => void;
  put: (x: number, y: number, z: number, block: string) => void;
  /** True where this part has written nothing. */
  free: (x: number, y: number, z: number) => boolean;
  solid: (x: number, y: number, z: number) => boolean;
  /** A steady random number from 0 to 1 for a cell. */
  chance: (x: number, y: number, z: number) => number;
};

/** In place of a block: an empty cell that is pasted as air. */
export const EMPTY = "empty";

export function disc(radius: number, y: readonly [number, number]): Region {
  const reach = Math.ceil(radius);
  return { x: [-reach, reach], y, z: [-reach, reach] };
}

export function brush(ctx: BuildContext): Brush {
  const salt = ctx.rng() * 1000;
  const put = (x: number, y: number, z: number, block: string) => {
    ctx.set(x, y, z, block === EMPTY ? ctx.AIR : ctx.mat.block(block));
  };
  const free = (x: number, y: number, z: number) =>
    ctx.get(x, y, z) === ctx.KEEP;
  const row = ({ x: xs }: Region, y: number, z: number, rule: Rule) => {
    for (let x = xs[0]; x <= xs[1]; x += 1) {
      const bearing = (Math.atan2(x, z) * 180) / Math.PI;
      const block = rule({ x, y, z, r: Math.hypot(x, z), bearing });
      if (block !== null) put(x, y, z, block);
    }
  };
  return {
    put,
    free,
    solid: (x, y, z) =>
      !free(x, y, z) &&
      ctx.get(x, y, z) !== ctx.AIR &&
      !ctx.get(x, y, z).startsWith("minecraft:light["),
    chance: (x, y, z) => {
      const wave =
        Math.sin(x * 12.99 + y * 47.23 + z * 78.23 + salt) * 43_758.5;
      return wave - Math.floor(wave);
    },
    paint: (region, rule) => {
      for (let y = region.y[0]; y <= region.y[1]; y += 1)
        for (let z = region.z[0]; z <= region.z[1]; z += 1)
          row(region, y, z, rule);
    },
  };
}

/** How far a bearing is from the nearest multiple of `step`, in degrees. */
export function offBeat(bearing: number, step: number, start = 0): number {
  const s = (((bearing - start) % step) + step) % step;
  return Math.min(s, step - s);
}
