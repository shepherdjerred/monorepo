/** A keeper's hive, made as keepers make them, but for bees the size of cats. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { room } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { GLOW, HONEY, nest, plate, vat, WAX } from "./wax.ts";

const POST = "stripped_spruce_log";
const DARK = "stripped_dark_oak_log";
const COPPER = "waxed_oxidized_cut_copper";
/** Lowest course of each box. */
const BOXES = [3, 9, 15] as const;

function stack(ctx: BuildContext): void {
  for (const x of [-4, 4])
    for (const z of [-3, 3]) {
      ctx.fill({ x, y: 0, z, w: 1, h: 2, d: 1 }, "stone_bricks");
      ctx.set(x, 0, z + Math.sign(z), "stone_brick_slab[type=bottom]");
    }
  for (const [i, y] of BOXES.entries()) {
    const h = i === 2 ? 4 : 5;
    room(
      ctx,
      { x: -5, y, z: -4, w: 11, h, d: 9 },
      {
        wall: i === 1 ? "birch_planks" : "calcite",
        floor: ["spruce_planks", WAX, "stripped_birch_log[axis=x]"][i] ?? WAX,
        post: POST,
      },
    );
    // The lip each box rests on stands out all the way round.
    ctx.fill(
      { x: -6, y: y - 1, z: -5, w: 13, h: 1, d: 1 },
      `dark_oak_slab[type=top]`,
    );
    ctx.fill(
      { x: -6, y: y - 1, z: 5, w: 13, h: 1, d: 1 },
      `dark_oak_slab[type=top]`,
    );
    for (const x of [-6, 6])
      ctx.fill(
        { x, y: y - 1, z: -4, w: 1, h: 1, d: 9 },
        `dark_oak_slab[type=top]`,
      );
    // Handholds, cut so that the keeper can lift a box off.
    for (const x of [-5, 5])
      ctx.fill({ x, y: y + 2, z: -1, w: 1, h: 1, d: 3 }, HONEY);
  }
  ctx.fill({ x: -5, y: 19, z: -4, w: 11, h: 1, d: 9 }, COPPER);
  for (const [z, d] of [
    [-5, 1],
    [5, 1],
  ] as const)
    ctx.fill(
      { x: -6, y: 19, z, w: 13, h: 1, d },
      `${COPPER}_slab[type=bottom]`,
    );
  for (const x of [-6, 6])
    ctx.fill(
      { x, y: 19, z: -4, w: 1, h: 1, d: 9 },
      `${COPPER}_slab[type=bottom]`,
    );
  ctx.fill(
    { x: -4, y: 20, z: -3, w: 9, h: 1, d: 7 },
    `${COPPER}_slab[type=bottom]`,
  );
}

/** The board the bees land on. It makes a good porch. */
function porch(ctx: BuildContext): void {
  ctx.fill({ x: -3, y: 2, z: 5, w: 7, h: 1, d: 2 }, "spruce_planks");
  for (const x of [-3, 3]) {
    ctx.fill({ x, y: 0, z: 6, w: 1, h: 2, d: 1 }, POST);
    ctx.fill({ x, y: 3, z: 5, w: 1, h: 1, d: 2 }, "spruce_fence");
    lantern(ctx, [x, 4, 6], false);
  }
  for (let i = 0; i < 3; i += 1)
    ctx.fill(
      { x: -1, y: 2 - i, z: 7 + i, w: 3, h: 1, d: 1 },
      "spruce_stairs[facing=north]",
    );
  ctx.fill({ x: -1, y: 1, z: 7, w: 3, h: 1, d: 1 }, "spruce_planks");
  ctx.fill({ x: -1, y: 0, z: 7, w: 3, h: 1, d: 2 }, "spruce_planks");
  ctx.fill({ x: -1, y: 3, z: 4, w: 3, h: 2, d: 1 }, ctx.AIR);
  beam(ctx, [-2, 5, 5], [2, 5, 5], DARK);
  porthole(ctx, [0, 11, 4], "front", HONEY);
  for (const x of [-3, 3])
    ctx.fill({ x, y: 17, z: 4, w: 1, h: 1, d: 1 }, HONEY);
}

function rooms(ctx: BuildContext): void {
  const [low, mid, top] = BOXES;
  // The brood box: frames of comb hang along the walls, nests at the end.
  for (const x of [-3, 3]) {
    plate(ctx, { x, y: low, z: -2, w: 1, h: 4, d: 5 });
    beam(ctx, [x, low + 4, -3], [x, low + 4, 3], DARK);
  }
  for (const x of [-1, 0, 1]) {
    nest(ctx, [x, low, -3], "front");
    if (x !== 0) nest(ctx, [x, low + 1, -3], "front");
  }
  ctx.set(0, low + 1, -3, GLOW);
  lantern(ctx, [0, low + 4, 1], true);
  mastLadder(ctx, { x: -4, z: -2, top: mid - 1, bottom: low }, POST);
  // The second box: two frames stand across it, so the way through winds.
  plate(ctx, { x: -2, y: mid, z: -1, w: 6, h: 4, d: 1 });
  beam(ctx, [-4, mid + 4, -1], [4, mid + 4, -1], DARK);
  plate(ctx, { x: -4, y: mid, z: 2, w: 6, h: 3, d: 1 });
  ctx.set(3, mid, -3, "chest[facing=west,type=single]");
  ctx.set(2, mid, -3, "potted_allium");
  lantern(ctx, [0, mid + 4, -3], true);
  lantern(ctx, [0, mid + 4, 1], true);
  // In the corner, on the side wall: the last frame hangs right behind it.
  ctx.fill({ x: 4, y: mid, z: 3, w: 1, h: 6, d: 1 }, "ladder[facing=west]");
  // The honey box: full vats, and the keeper's stool.
  vat(ctx, [-3, top, 0]);
  vat(ctx, [1, top, -2]);
  ctx.set(-4, top, 3, "barrel[facing=up]");
  ctx.set(-3, top, 3, "barrel[facing=up]");
  ctx.set(4, top, -2, "spruce_stairs[facing=east]");
  ctx.set(4, top, -3, "beehive[facing=south,honey_level=0]");
}

/** One frame drawn up through the roof to see how the honey does. */
function drawn(ctx: BuildContext): void {
  plate(ctx, { x: -3, y: 20, z: 1, w: 7, h: 2, d: 1 });
  beam(ctx, [-4, 22, 1], [4, 22, 1], DARK);
  for (const x of [-4, 4]) ctx.fill({ x, y: 20, z: 1, w: 1, h: 2, d: 1 }, POST);
}

export function boxHive(ctx: BuildContext): void {
  stack(ctx);
  porch(ctx);
  rooms(ctx);
  drawn(ctx);
  for (const [x, z, plant] of [
    [-5, 8, "cornflower"],
    [-6, 7, "poppy"],
    [6, 7, "oxeye_daisy"],
    [7, 6, "dandelion"],
  ] as const) {
    ctx.fill({ x, y: -4, z, w: 1, h: 4, d: 1 }, "packed_mud");
    ctx.set(x, 0, z, `potted_${plant}`);
  }
}
