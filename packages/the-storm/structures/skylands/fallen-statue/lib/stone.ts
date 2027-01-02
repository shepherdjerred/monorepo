/** The statue's stone, and the shapes every ruin of it is carved from. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type {
  Bounds,
  Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  cutCopper,
  fitPosed,
  type Cell,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const YARD: Bounds = [-9, -3, -9, 9, 13, 9];
export const PATINA = cutCopper("waxed_oxidized");
const kitOf = (name: string): Kit => ({
  full: name,
  stairs: `${name}_stairs`,
  slab: `${name}_slab`,
});
export const PALE = kitOf("polished_diorite");
const WORN = kitOf("polished_andesite");

/** Pale stone, weathered in patches that follow the statue, not the world. */
const marble =
  (ctx: BuildContext) =>
  (u: number, v: number, w: number): Kit => {
    const wear = ctx.noise(u + v * 0.7 + 40, w + v * 0.7, { scale: 3 });
    return wear > 0.68 ? WORN : PALE;
  };

export type Shape = (u: number, v: number, w: number) => boolean;

/**
 * Adds a shape over what stands already. Where its rounded edge would cut a
 * slab or stair out of whole stone, the cell stays whole.
 */
export function overlay(
  ctx: BuildContext,
  pose: Pose,
  solid: Pick<Parameters<typeof fitPosed>[2], "inside" | "kit">,
): void {
  const whole = [...cellsIn(YARD)].filter(([x, y, z]) =>
    /(?:diorite|andesite|copper)$/u.test(ctx.get(x, y, z)),
  );
  fitPosed(ctx, pose, { bounds: YARD, ...solid });
  for (const [x, y, z] of whole) {
    const now = ctx.get(x, y, z);
    if (/_(?:slab|stairs)\[/u.test(now))
      ctx.set(x, y, z, now.replace(/_(?:slab|stairs)\[.*$/u, ""));
  }
}

export const carve = (ctx: BuildContext, pose: Pose, inside: Shape): void => {
  overlay(ctx, pose, { inside, kit: marble(ctx) });
};

export const ball =
  ([cu, cv, cw]: Cell, [ru, rv, rw]: Cell): Shape =>
  (u, v, w) =>
    ((u - cu) / ru) ** 2 + ((v - cv) / rv) ** 2 + ((w - cw) / rw) ** 2 < 1;

/** A limb: a round bar between two points, thinning from `r0` to `r1`. */
export const limb =
  (from: Cell, to: Cell, [r0, r1]: readonly [number, number]): Shape =>
  (u, v, w) => {
    const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
    const long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    const along =
      ((u - from[0]) * d[0] + (v - from[1]) * d[1] + (w - from[2]) * d[2]) /
      long;
    const t = Math.min(1, Math.max(0, along));
    const away = Math.hypot(
      u - from[0] - d[0] * t,
      v - from[1] - d[1] * t,
      w - from[2] - d[2] * t,
    );
    return away < r0 + (r1 - r0) * t;
  };

/** Broken stone lying about. */
export function rubble(ctx: BuildContext, spots: readonly Cell[]): void {
  for (const [i, [x, y, z]] of spots.entries())
    ctx.set(
      x,
      y,
      z,
      [
        "diorite",
        "andesite_slab[type=bottom]",
        "polished_diorite_slab[type=bottom]",
      ][i % 3] ?? "diorite",
    );
}

/** Goggles, cap and face of a head whose middle is `at`, `r` across. */
export function face(ctx: BuildContext, pose: Pose, r: number): void {
  const skull = ball([0, 0, 0], [r, r * 1.15, r]);
  carve(ctx, pose, skull);
  // The brow and nose.
  carve(
    ctx,
    pose,
    (u, v, w) =>
      Math.abs(u) < 0.6 && v > -r * 0.35 && v < r * 0.2 && w > 0 && w < r + 1.1,
  );
  overlay(ctx, pose, {
    inside: (u, v, w) =>
      v > r * 0.55 - w * 0.06 &&
      ball([0, 0, 0], [r + 0.6, r * 1.15 + 0.6, r + 0.6])(u, v, w),
    kit: PATINA,
  });
}
