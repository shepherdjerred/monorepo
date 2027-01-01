/** Ground, garden and woodpile pieces shared by the three huts. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";

/** Turf for the whole plot, rounded at the corners, with soil under it. */
export function turf(ctx: BuildContext): void {
  for (let x = -6; x <= 6; x += 1)
    for (let z = -6; z <= 6; z += 1) {
      if (Math.hypot(x, z) >= 7.6) continue;
      ctx.set(x, -1, z, "grass_block");
      ctx.set(x, -2, z, "dirt");
      ctx.set(x, -3, z, "dirt");
    }
}

/** A bed of ripe-ish vegetables behind a low edge of logs. */
export function garden(
  ctx: BuildContext,
  bed: { x: number; z: number; w: number; d: number },
): void {
  const { x: x0, z: z0, w, d } = bed;
  const crops = [
    (age: number) => `carrots[age=${age.toString()}]`,
    (age: number) => `potatoes[age=${age.toString()}]`,
    (age: number) => `beetroots[age=${Math.min(3, age >> 1).toString()}]`,
  ];
  for (let x = x0; x < x0 + w; x += 1)
    for (let z = z0; z < z0 + d; z += 1) {
      ctx.set(x, -1, z, "farmland");
      const crop = crops[(w > d ? z - z0 : x - x0) % crops.length];
      if (crop !== undefined)
        ctx.set(x, 0, z, crop(3 + Math.floor(ctx.rng() * 5)));
    }
}

/** Worn path along a list of cells. */
export function path(
  ctx: BuildContext,
  cells: readonly (readonly [number, number])[],
): void {
  for (const [x, z] of cells)
    ctx.set(x, -1, z, ctx.rng() > 0.3 ? "dirt_path" : "coarse_dirt");
}

/** Split logs, ends showing toward +x; `rows` gives each layer's length in z. */
export function woodpile(
  ctx: BuildContext,
  pile: { x: number; z: number; rows: readonly number[]; log: string },
): void {
  for (const [y, length] of pile.rows.entries())
    for (let i = 0; i < length; i += 1)
      ctx.set(pile.x, y, pile.z + i, ctx.mat.axis(pile.log, "x"));
}

export function plants(
  ctx: BuildContext,
  list: readonly (readonly [number, number, string])[],
): void {
  for (const [x, z, id] of list) ctx.set(x, 0, z, ctx.mat.block(id));
}

/** A lantern hung from a leaning fence-post gallows. */
export function gallows(
  ctx: BuildContext,
  x: number,
  z: number,
  dx: number,
): void {
  for (let y = 0; y <= 2; y += 1) ctx.set(x, y, z, "spruce_fence");
  ctx.set(x + dx, 2, z, "spruce_fence");
  ctx.set(x + dx, 1, z, "lantern[hanging=true]");
}
