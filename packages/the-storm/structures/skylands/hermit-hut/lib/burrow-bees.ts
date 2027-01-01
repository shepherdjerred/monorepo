/** Everything the beekeeper lives for: hives in the walls, the yard and the den. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { lamp } from "./yard.ts";

const hive = (
  ctx: BuildContext,
  facing: "north" | "south" | "west",
  honey: number,
): string =>
  ctx.mat.block("beehive", { facing, honey_level: honey.toString() });

export function honeyDen(ctx: BuildContext): void {
  const { mat } = ctx;
  // The comb wall: wax and lit honey, with the backs of the wall hives in it.
  ctx.fill({ x: -3, y: 0, z: -5, w: 3, h: 3, d: 1 }, "honeycomb_block");
  ctx.set(-2, 1, -5, "ochre_froglight");
  ctx.set(-1, 3, -2, "ochre_froglight");
  // A cold hearth, and rungs going up into the dark.
  ctx.set(1, 0, -5, "campfire[lit=false]");
  for (const x of [0, 1, 2])
    ctx.set(x, 2, -4, mat.axis("stripped_oak_log", "x"));
  // A straw bed.
  for (const z of [-2, -1]) ctx.set(-3, 0, z, mat.axis("hay_block", "z"));
  ctx.set(-3, 1, -2, "white_carpet");
  ctx.set(-3, 1, -1, "yellow_carpet");
  // Bottling bench under the round window: honey, wax candles, cut flowers.
  for (const z of [-3, -2, -1, 0])
    ctx.set(2, 0, z, mat.block("oak_slab", { type: "top" }));
  ctx.set(2, 1, -3, "honey_block");
  ctx.set(2, 1, -2, "yellow_candle[candles=4,lit=true]");
  ctx.set(2, 1, -1, "potted_allium");
  ctx.set(2, 1, 0, "yellow_candle[candles=2,lit=true]");
  ctx.set(2, 0, -4, hive(ctx, "south", 5));
  ctx.set(2, 1, -4, "potted_cornflower");
  ctx.set(-3, 0, -4, "barrel[facing=up]");
  ctx.set(-3, 1, -4, "potted_oxeye_daisy");
}

/** Bee boles in the back wall, and a stand of hives among the flowers. */
export function apiary(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([-4, -1, -6, 0, 2, -6]))
    ctx.set(x, y, z, x % 2 === 0 ? "stone_bricks" : "cobblestone");
  for (const x of [-4, -3, -2, -1, 0])
    ctx.set(x, x === -4 ? 2 : 3, -6, "cobblestone_slab[type=bottom]");
  for (const [x, honey] of [
    [-3, 5],
    [-1, 2],
  ] as const) {
    ctx.set(x, 1, -6, ctx.AIR);
    ctx.set(x, 1, -5, hive(ctx, "north", honey));
    ctx.set(
      x,
      2,
      -6,
      mat.stairs("cobblestone_stairs", { ascend: "front", half: "top" }),
    );
  }
  for (const [z, honey] of [
    [3, 5],
    [4, 0],
    [5, 4],
  ] as const) {
    ctx.set(5, 0, z, mat.block("oak_slab", { type: "top" }));
    ctx.set(5, 1, z, hive(ctx, "west", honey));
    ctx.set(5, 2, z, mat.block("spruce_slab", { type: "bottom" }));
  }
  ctx.set(4, 0, 6, "oak_fence");
  lamp(ctx, [4, 1, 6], false);
  for (const [x, z, flower] of [
    [4, 3, "cornflower"],
    [4, 4, "oxeye_daisy"],
    [4, 5, "allium"],
    [3, 4, "dandelion"],
    [2, 4, "cornflower"],
    [3, 5, "poppy"],
  ] as const)
    ctx.set(x, 0, z, flower);
}
