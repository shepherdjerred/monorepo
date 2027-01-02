/** A harp as tall as a house. The wind plays it, and someone comes to listen. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const BOARD = "stripped_dark_oak_log";
const COPPER = "waxed_oxidized_cut_copper";
const STRING = "waxed_copper_chain";

/** Top of the sounding board, which climbs from the pillar's foot. */
const board = (x: number): number => Math.round((4 - x) * 0.72);
/** Underside of the neck: a dip, then a rise to the pillar. */
const neck = (x: number): number =>
  Math.round(9.4 + ((x + 1) / 5) ** 2 * (x > -1 ? 2.4 : 1.2));

/** The neck overlaps itself by one block wherever it steps. */
const under = (x: number): number => Math.min(neck(x), neck(x + 1));

function frame(ctx: BuildContext): void {
  for (let x = -5; x <= 4; x += 1) {
    const low = board(x);
    ctx.fill({ x, y: Math.max(0, low - 1), z: -1, w: 1, h: 2, d: 3 }, BOARD);
    const reach = Math.max(neck(x), neck(x + 1)) - under(x) + 1;
    ctx.fill({ x, y: under(x), z: 0, w: 1, h: reach, d: 1 }, COPPER);
  }
  // The pillar, and the short shoulder at the other end.
  beam(ctx, [5, 0, 0], [5, 11, 0], "stripped_spruce_log");
  ctx.fill({ x: 5, y: 12, z: 0, w: 1, h: 2, d: 1 }, COPPER);
  ctx.set(6, 13, 0, `${COPPER}_stairs[facing=west,half=top]`);
  beam(ctx, [-5, board(-5), 0], [-5, neck(-5), 0], "stripped_spruce_log");
  ctx.set(-6, neck(-5), 0, `${COPPER}_stairs[facing=east,half=top]`);
  // Struts front and back, for the gales.
  for (const z of [-2, 2]) {
    ctx.set(5, 0, z, "stone_bricks");
    ctx.set(
      5,
      1,
      z / 2,
      ctx.mat.stairs("stone_brick_stairs", {
        ascend: z < 0 ? "front" : "back",
      }),
    );
  }
}

function strings(ctx: BuildContext): void {
  for (let x = -4; x <= 3; x += 1)
    for (let y = board(x) + 1; y < under(x); y += 1)
      if (x !== 0) ctx.set(x, y, 0, ctx.mat.axis(STRING, "y"));
  // One string broke, and nobody has dared to mend it.
  ctx.set(0, under(0) - 1, 0, ctx.mat.axis(STRING, "y"));
  ctx.set(0, under(0) - 2, 0, ctx.mat.axis(STRING, "y"));
}

export function windHarp(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-7, -1, -6, 7, -1, 6]))
    if ((x / 7.3) ** 2 + (z / 5.6) ** 2 < 1)
      ctx.set(
        x,
        -1,
        z,
        (x + z) % 3 === 0 ? "polished_andesite" : "stone_bricks",
      );
  frame(ctx);
  // Blocks of calcite carry the high end of the sounding board.
  for (let x = -5; x <= -1; x += 1)
    ctx.fill(
      { x, y: 0, z: 0, w: 1, h: Math.max(1, board(x) - 1), d: 1 },
      "calcite",
    );
  strings(ctx);
  // The listener's bench. The offerings are under the seat.
  for (const x of [-1, 0, 1])
    ctx.set(x, 0, 4, ctx.mat.stairs("spruce_stairs", { ascend: "front" }));
  ctx.set(2, 0, 4, "barrel[facing=up]");
  ctx.set(2, 1, 4, "white_carpet");
  ctx.set(-2, 0, 4, "stone_bricks");
  lantern(ctx, [-2, 1, 4], false);
  lantern(ctx, [-3, 0, -3], false);
}
