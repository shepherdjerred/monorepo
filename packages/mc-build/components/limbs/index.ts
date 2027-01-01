/**
 * Round, tapering, bending limbs for things that grew: bones, roots, trunks,
 * horns. They come with the fill, carve and ball they are drawn with.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  type Bounds,
  type Inside,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lineCells,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export type Limb = {
  from: Cell;
  to: Cell;
  /** Radius at each end. */
  thick: readonly [from: number, to: number];
  /** How far the middle is pushed away from the straight line. */
  bend?: Cell;
  /** Overrides the material chosen by the limb's direction. */
  material?: Material;
};
type Grain = Record<"x" | "y" | "z", Material>;

/** Fills the cells of a box that pass a test, and hollows boxes out again. */
export function brush(ctx: BuildContext) {
  const fill = (bounds: Bounds, material: Material, where?: Inside): void => {
    for (const [x, y, z] of cellsIn(bounds))
      if (where === undefined || where(x, y, z)) ctx.set(x, y, z, material);
  };
  /** Hollows out what has been drawn, and any ground, in a box. */
  const carve = (bounds: Bounds): void => {
    fill(bounds, ctx.AIR);
  };
  return { fill, carve };
}

/** `grain` is the material of a limb that runs mostly along each axis. */
export function limbs(ctx: BuildContext, grain: Grain) {
  const { fill, carve } = brush(ctx);
  const ball = ([x, y, z]: Cell, r: number, material: Material): void => {
    const n = Math.ceil(r);
    fill(
      [
        Math.round(x) - n,
        Math.round(y) - n,
        Math.round(z) - n,
        Math.round(x) + n,
        Math.round(y) + n,
        Math.round(z) + n,
      ],
      material,
      (a, b, c) => Math.hypot(a - x, b - y, c - z) <= r,
    );
  };
  /** A tapering, bending limb whose blocks run along its length. */
  const limb = ({
    from,
    to,
    thick,
    bend = [0, 0, 0],
    material,
  }: Limb): void => {
    const delta = ([0, 1, 2] as const).map((k) => to[k] - from[k]);
    const [dx = 0, dy = 0, dz = 0] = delta.map((d) => Math.abs(d));
    const flat = dx > dz ? "x" : "z";
    const skin = material ?? grain[dy >= Math.max(dx, dz) ? "y" : flat];
    const steps = Math.ceil(Math.hypot(dx, dy, dz) * 2.5) + 1;
    let last: Cell | undefined;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const bow = Math.sin(Math.PI * t);
      const at = ([0, 1, 2] as const).map(
        (k) => from[k] + (to[k] - from[k]) * t + bend[k] * bow,
      );
      const [x = 0, y = 0, z = 0] = at;
      ball([x, y, z], thick[0] + (thick[1] - thick[0]) * t, skin);
      // The core joins face to face, however thin the tip is.
      const core: Cell = [Math.round(x), Math.round(y), Math.round(z)];
      for (const [a, b, c] of lineCells(last ?? core, core))
        ctx.set(a, b, c, skin);
      last = core;
    }
  };
  return { fill, carve, ball, limb };
}
