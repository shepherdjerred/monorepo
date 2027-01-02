/** The landing on the cliff: a timber crane, a deck over the drop, a mast. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  lantern,
  mastLadder,
  platform,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const CHAIN = "waxed_oxidized_copper_chain";
export const POST = "stripped_spruce_log";
const BOOM = "stripped_dark_oak_log";
const RAIL = "spruce_fence";

/** Two booms at x = ±`x`, `y` above the ground, weighed down at the back. */
export function booms(ctx: BuildContext, x: number, y: number): void {
  for (const side of [-x, x]) {
    beam(ctx, [side, y, -6], [side, y, 6], BOOM);
    ctx.fill({ x: side, y: 0, z: -2, w: 1, h: y, d: 1 }, POST);
    beam(ctx, [side, 1, -3], [side, y - 1, -6], "dark_oak_fence");
    ctx.fill(
      { x: side, y: y - 2, z: -1, w: 1, h: 1, d: 1 },
      "dark_oak_stairs[facing=north,half=bottom]",
    );
    beam(ctx, [side, y - 2, -1], [side, y - 1, 1], "dark_oak_log");
    ctx.fill({ x: side, y: -4, z: -3, w: 1, h: 4, d: 2 }, "stone_bricks");
    // The counterweight: a crate of stone on the tail of the boom.
    ctx.fill(
      { x: side, y: y - 2, z: -6, w: 1, h: 2, d: 1 },
      "polished_andesite",
    );
    ctx.fill(
      { x: side, y: y + 1, z: -6, w: 1, h: 1, d: 2 },
      "polished_andesite_slab[type=bottom]",
    );
  }
  beam(ctx, [-x, y + 1, -2], [x, y + 1, -2], BOOM);
  for (const side of [-x, x]) ctx.set(side, y + 1, -2, "dark_oak_planks");
  for (const side of [-1, 1]) lantern(ctx, [side * (x - 1), y, -2], true);
}

/**
 * The deck, from the land out to just past the ladder, with a hatch for it.
 * The mast runs on down to `bottom`.
 */
export function landing(
  ctx: BuildContext,
  hatch: { x: number; z: number; bottom: number },
): void {
  const { x, z, bottom } = hatch;
  ctx.fill({ x: x - 2, y: -1, z: -3, w: 5, h: 1, d: 3 }, "spruce_planks");
  ctx.fill({ x: x - 2, y: -4, z: -3, w: 5, h: 3, d: 3 }, "stone_bricks");
  platform(
    ctx,
    { x: x - 2, y: -1, z: 0, w: 5, d: z + 2 },
    {
      deck: "spruce_planks",
      rail: RAIL,
      open: (px, pz) => pz === 0 && Math.abs(px - x) < 2,
    },
  );
  for (const side of [x - 2, x + 2])
    beam(ctx, [side, -4, 0], [side, -2, z], "dark_oak_log");
  mastLadder(ctx, { x, z, top: -1, bottom }, POST);
}
