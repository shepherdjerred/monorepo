/** The farm round the mill: fenced plots, a barn and what lies about. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { room } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  cutCopper,
  gable,
  lantern,
  planks,
  porthole,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const PATINA = cutCopper("waxed_oxidized");
export const POST = "stripped_spruce_log";
export const DARK = "stripped_dark_oak_log";
const FENCE = "spruce_fence";

export const WHEAT = "wheat[age=7]";
export const BEET = "beetroots[age=3]";
export const CARROT = "carrots[age=7]";
export const POTATO = "potatoes[age=7]";

/** A fenced plot of crops in rows along z, with a water channel down it. */
export function field(
  ctx: BuildContext,
  plot: { x: number; z: number; w: number; d: number },
  rows: readonly string[],
  gate: { x: number; z: number; facing: "south" | "east" },
): void {
  const { x, z, w, d } = plot;
  const channel = Math.floor(w / 2);
  for (const [cx, , cz] of cellsIn([x, 0, z, x + w - 1, 0, z + d - 1])) {
    const [i, k] = [cx - x, cz - z];
    const edge = [0, w - 1].includes(i) || [0, d - 1].includes(k);
    if (edge) {
      ctx.set(cx, 0, cz, FENCE);
      ctx.set(cx, -1, cz, "packed_mud");
    } else if (i === channel) {
      ctx.set(cx, -1, cz, "water");
      ctx.set(cx, -2, cz, "packed_mud");
    } else {
      const row = rows[(i - 1) % rows.length] ?? WHEAT;
      ctx.set(cx, -1, cz, "farmland[moisture=7]");
      ctx.set(cx, 0, cz, row);
    }
  }
  ctx.set(gate.x, 0, gate.z, `spruce_fence_gate[facing=${gate.facing}]`);
}

/** Someone's coat on a post, so the crows think twice. */
export function scarecrow(ctx: BuildContext, [x, y, z]: Cell): void {
  ctx.fill({ x, y, z, w: 1, h: 2, d: 1 }, FENCE);
  ctx.set(x, y + 2, z, "carved_pumpkin[facing=south]");
  for (const side of [-1, 1]) ctx.set(x + side, y + 1, z, FENCE);
}

/** A cart with its shafts on the ground. */
export function cart(ctx: BuildContext, [x, y, z]: Cell): void {
  const wood = planks("spruce");
  ctx.fill({ x, y, z, w: 2, h: 1, d: 3 }, "spruce_slab[type=top]");
  for (const side of [-1, 2])
    ctx.set(
      x + side,
      y,
      z + 1,
      `grindstone[face=wall,facing=${side < 0 ? "west" : "east"}]`,
    );
  ctx.fill({ x, y: y + 1, z, w: 2, h: 1, d: 2 }, "hay_block[axis=z]");
  ctx.set(x, y, z + 3, ctx.mat.block(wood.slab, { type: "bottom" }));
}

/**
 * A little barn, door to the front (+z), its roof along z. The chest is under
 * the hay at the back.
 */
export function barn(
  ctx: BuildContext,
  at: { x: number; z: number; w: number; d: number },
  wall: string,
): void {
  const { x, z, w, d } = at;
  const middle = x + Math.floor(w / 2);
  const front = z + d - 1;
  room(
    ctx,
    { ...at, y: 0, h: 4 },
    { wall, floor: "packed_mud", post: POST, base: "cobblestone" },
  );
  gable(ctx, { ...at, y: 4 }, { ridge: "z", kit: PATINA, infill: wall });
  ctx.fill({ x: middle - 1, y: 0, z: front, w: 3, h: 3, d: 1 }, ctx.AIR);
  beam(ctx, [x + 1, 3, front], [x + w - 2, 3, front], DARK);
  porthole(ctx, [middle, 5, front], "front");
  for (const side of [x, x + w - 1])
    ctx.fill({ x: side, y: 2, z: z + 2, w: 1, h: 1, d: d - 4 }, "glass_pane");
  beam(ctx, [x, 4, z + 2], [x + w - 1, 4, z + 2], DARK);
  lantern(ctx, [middle, 3, z + 2], true);
  ctx.fill({ x: x + 1, y: 0, z: z + 1, w: w - 2, h: 2, d: 1 }, "hay_block");
  ctx.set(x + 1, 0, z + 2, "chest[facing=east,type=single]");
  ctx.set(x + 1, 1, z + 2, "spruce_trapdoor[half=bottom,facing=east]");
  ctx.set(x + w - 2, 0, z + 2, "hay_block");
  ctx.set(x + w - 2, 0, z + 3, "composter[level=4]");
}

/** Millstones under their hopper, turned by the shaft above. */
export function millstones(
  ctx: BuildContext,
  [x, y, z]: Cell,
  shaftTop: number,
): void {
  ctx.fill({ x: x - 1, y, z: z - 1, w: 3, h: 1, d: 3 }, "smooth_stone");
  ctx.fill(
    { x: x - 1, y: y + 1, z: z - 1, w: 3, h: 1, d: 3 },
    "polished_andesite_slab[type=bottom]",
  );
  beam(ctx, [x, y + 1, z], [x, shaftTop, z], DARK);
}
