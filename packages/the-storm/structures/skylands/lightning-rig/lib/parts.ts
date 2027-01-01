/** Stone that will not burn, copper that will not rust, and lit bulbs. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  cutCopper,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const COPPER = cutCopper("waxed");
export const PATINA = cutCopper("waxed_oxidized");
export const CHAIN = "waxed_oxidized_copper_chain";
export const BARS = "waxed_oxidized_copper_bars";
export const BULB = "waxed_copper_bulb[lit=true]";
export const SLATE: Kit = {
  full: "deepslate_tiles",
  stairs: "deepslate_tile_stairs",
  slab: "deepslate_tile_slab",
};

export const masonry = (ctx: BuildContext): Material =>
  ctx.mat.noise(
    [
      ["deepslate_bricks", 5],
      ["deepslate_tiles", 2],
      ["cracked_deepslate_bricks", 1],
    ],
    { scale: 2 },
  );

/** A rod to catch the strike. */
export function rod(ctx: BuildContext, [x, y, z]: Cell, height: number): void {
  for (let i = 0; i < height; i += 1)
    ctx.set(x, y + i, z, "waxed_lightning_rod[facing=up]");
}

/** A level ring of round copper, `thick` from its middle to its skin. */
export function toroid(
  ctx: BuildContext,
  [cx, cy, cz]: Cell,
  size: { radius: number; thick: number; kit: Kit },
): void {
  const { radius, thick, kit } = size;
  const r = Math.ceil(radius + thick);
  fitSolid(ctx, {
    bounds: [cx - r, cy - 2, cz - r, cx + r, cy + 2, cz + r],
    inside: (x, y, z) =>
      (Math.hypot(x - cx - 0.5, z - cz - 0.5) - radius) ** 2 +
        (y - cy - 0.5) ** 2 <
      thick * thick,
    kit,
  });
}

/** A floor disc. */
export function disc(
  ctx: BuildContext,
  [cx, y, cz]: Cell,
  radius: number,
  material: Material,
): void {
  const r = Math.ceil(radius);
  for (const [x, , z] of cellsIn([cx - r, y, cz - r, cx + r, y, cz + r]))
    if (Math.hypot(x - cx, z - cz) < radius) ctx.set(x, y, z, material);
}
