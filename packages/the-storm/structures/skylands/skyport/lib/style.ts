/** The Skywrights' palette: calcite, tuff and oxidised copper on dark spruce. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { copper, wood } from "./kit.ts";

export function createStyle(ctx: BuildContext) {
  const { mat } = ctx;
  const masonry = mat.noise(
    [
      ["stone_bricks", 7],
      ["tuff_bricks", 3],
      ["andesite", 1],
    ],
    { scale: 3 },
  );
  const rough = mat.noise(
    [
      ["tuff_bricks", 4],
      ["tuff", 3],
      ["cobblestone", 2],
      ["mossy_cobblestone", 2],
    ],
    { scale: 3 },
  );
  /** Masonry that gets darker and mossier downwards. */
  const stone: Material = (x, y, z) => {
    const line = -3 - ctx.noise(x, z, { scale: 4, salt: 3 }) * 4;
    const pick = y < line ? rough : masonry;
    return typeof pick === "string" ? pick : pick(x, y, z);
  };
  return {
    masonry,
    stone,
    stoneStairs: "stone_brick_stairs",
    stoneSlab: "stone_brick_slab",
    stoneWall: "stone_brick_wall",
    plaster: mat.noise(
      [
        ["calcite", 8],
        ["polished_diorite", 1],
      ],
      { scale: 4 },
    ),
    frame: "spruce_log",
    beam: "stripped_spruce_log",
    dark: "dark_oak_log",
    copper: copper(ctx),
    spruce: wood(ctx, "spruce"),
    oak: wood(ctx, "dark_oak"),
    lamp: "waxed_copper_lantern",
    glass: "glass_pane",
    accent: "waxed_cut_copper",
    hang: (x: number, y: number, z: number): void => {
      ctx.set(x, y, z, mat.block("waxed_copper_lantern", { hanging: "true" }));
    },
    stand: (x: number, y: number, z: number): void => {
      ctx.set(x, y, z, mat.block("waxed_copper_lantern", { hanging: "false" }));
    },
  };
}

export type Style = ReturnType<typeof createStyle>;

export function empty(ctx: BuildContext, x: number, y: number, z: number) {
  const state = ctx.get(x, y, z);
  return state === ctx.KEEP || state === ctx.AIR;
}

export const OPPOSITE = {
  front: "back",
  back: "front",
  left: "right",
  right: "left",
} as const satisfies Record<Dir, Dir>;

/** Which way a stair on a ring climbs to face its centre. */
export function inward(dx: number, dz: number): Dir {
  if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? "left" : "right";
  return dz > 0 ? "back" : "front";
}
