/** Wax, comb and honey, and the pieces every hive is furnished with. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Box, Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Cell } from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const WAX = "honeycomb_block";
export const HONEY = "orange_stained_glass";
export const GLOW = "ochre_froglight";

/** A nest heavy with honey. */
export function nest(ctx: BuildContext, at: Cell, facing: Dir): void {
  ctx.set(
    ...at,
    ctx.mat.block("bee_nest", {
      honey_level: "5",
      facing: { front: "south", back: "north", left: "west", right: "east" }[
        facing
      ],
    }),
  );
}

/**
 * A plate of comb, one block thick: each row of cells sits half a cell along
 * from the one below. Some cells are capped, some hold honey.
 */
export function plate(ctx: BuildContext, box: Box): void {
  const { x, y, z, w, h, d } = box;
  for (const [cx, cy, cz] of cellsIn([
    x,
    y,
    z,
    x + w - 1,
    y + h - 1,
    z + d - 1,
  ])) {
    const along = w > d ? cx - x : cz - z;
    const row = cy - y;
    const hole = (along + row) % 2 === 1;
    const full = ctx.noise(cx * 3 + cy * 5, cz * 3 + cy, { scale: 2 }) > 0.42;
    ctx.set(cx, cy, cz, hole ? (full ? HONEY : "honey_block") : WAX);
  }
}

/** A copper trough of honey, lit from under the floor. */
export function vat(ctx: BuildContext, [x, y, z]: Cell): void {
  const copper = "waxed_oxidized_cut_copper";
  ctx.fill({ x: x - 1, y, z: z - 1, w: 3, h: 1, d: 3 }, copper);
  ctx.set(x, y - 1, z, GLOW);
  ctx.set(x, y, z, HONEY);
  for (const dx of [-1, 1])
    for (const dz of [-1, 1])
      ctx.set(x + dx, y + 1, z + dz, `${copper}_slab[type=bottom]`);
}
