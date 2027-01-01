/** What all the piers share: the root on the cliff, struts, and fishing gear. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  beam,
  cutCopper,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const PATINA = cutCopper("waxed_oxidized");
export const CHAIN = "waxed_oxidized_copper_chain";
export const RAIL = "spruce_fence";
export const POST = "stripped_spruce_log";

export const boards = (ctx: BuildContext): Material =>
  ctx.mat.noise(
    [
      ["spruce_planks", 5],
      ["stripped_spruce_wood", 1],
    ],
    { scale: 1.5 },
  );

/** The stone root in the cliff, and two struts from it out to `reach`. */
export function root(ctx: BuildContext, x: number, reach: number): void {
  ctx.fill({ x: -x, y: -4, z: -3, w: 2 * x + 1, h: 3, d: 3 }, "stone_bricks");
  ctx.fill({ x: -x, y: -1, z: -3, w: 2 * x + 1, h: 1, d: 3 }, boards(ctx));
  for (const side of [-x, x]) {
    ctx.fill({ x: side, y: -9, z: -2, w: 1, h: 5, d: 2 }, "stone_bricks");
    beam(ctx, [side, -8, 0], [side, -2, reach], "dark_oak_log");
  }
}

/** A rod standing in the rail at `z`, its line hanging clear of the pier. */
export function rodAndLine(
  ctx: BuildContext,
  [x, z]: readonly [number, number],
  length: number,
): void {
  ctx.fill({ x, y: 0, z, w: 1, h: 3, d: 1 }, RAIL);
  ctx.set(x, 3, z, "waxed_lightning_rod[facing=south]");
  ctx.set(x, 3, z + 1, "waxed_lightning_rod[facing=south]");
  for (let i = 0; i < length; i += 1)
    ctx.set(x, 2 - i, z + 1, ctx.mat.axis("iron_chain", "y"));
}
