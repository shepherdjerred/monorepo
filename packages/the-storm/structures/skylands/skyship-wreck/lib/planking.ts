/** Curved planking is laid in stair blocks; some of them should not be steps. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Cell } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bare } from "./rooms.ts";
import { YARD } from "./ship.ts";

const FULL: readonly (readonly [stairs: string, full: string])[] = [
  ["dark_oak_stairs", "dark_oak_planks"],
  ["spruce_stairs", "spruce_planks"],
  ["oak_stairs", "oak_planks"],
  ["waxed_oxidized_cut_copper_stairs", "waxed_oxidized_cut_copper"],
  ["smooth_quartz_stairs", "smooth_quartz"],
  ["polished_blackstone_brick_stairs", "polished_blackstone_bricks"],
  ["polished_blackstone_stairs", "polished_blackstone"],
];

/** Makes stair blocks of the planking whole, so nobody takes them for steps. */
export function square(ctx: BuildContext, ...cells: readonly Cell[]): void {
  for (const at of cells) {
    const state = ctx.get(...at);
    const kit = FULL.find(([stairs]) => state.includes(stairs));
    if (kit !== undefined) ctx.set(...at, kit[1]);
  }
}

/** Squares every step that has something lying on it. */
export function squareBuried(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn(YARD)) {
    const buried = y < YARD[4] && !bare(ctx, [x, y + 1, z]);
    if (buried && !ctx.get(x, y, z).includes("half=top"))
      square(ctx, [x, y, z]);
  }
}
