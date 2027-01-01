/** A round gate that hums when the wind is right, in a ring of banners. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const MIDDLE = 4;
const CHAIN = "waxed_oxidized_copper_chain";

function gate(ctx: BuildContext): void {
  const ring = (
    inner: number,
    outer: number,
    [z0, z1]: readonly [number, number],
    name: string,
  ): void => {
    fitSolid(ctx, {
      bounds: [-7, 0, z0, 7, 12, z1],
      inside: (x, y) => {
        const r = Math.hypot(x - 0.5, y - MIDDLE - 0.5);
        return r > inner && r < outer;
      },
      kit: { full: name, stairs: `${name}_stairs`, slab: `${name}_slab` },
    });
  };
  ring(3.6, 5.2, [-1, 1], "polished_diorite");
  ring(4.9, 5.7, [0, 0], "waxed_oxidized_cut_copper");
  ctx.fill({ x: -2, y: 0, z: -1, w: 5, h: 1, d: 3 }, ctx.AIR);
  for (const side of [-1, 1]) {
    ctx.fill(
      { x: side * 5 - 1, y: 0, z: -2, w: 3, h: 1, d: 5 },
      "stone_bricks",
    );
    ctx.fill(
      { x: side * 5 - 1, y: 1, z: -1, w: 3, h: 1, d: 3 },
      "stone_bricks",
    );
  }
  ctx.set(0, 10, 0, "waxed_oxidized_cut_copper");
  ctx.set(0, 11, 0, "waxed_oxidized_lightning_rod[facing=up]");
  for (const side of [-1, 1])
    ctx.set(
      side,
      10,
      0,
      ctx.mat.stairs("waxed_oxidized_cut_copper_stairs", {
        ascend: side < 0 ? "right" : "left",
      }),
    );
}

function paving(ctx: BuildContext): void {
  // Paving in the shape of a gust, curling in to the gate.
  for (const [x, , z] of cellsIn([-6, -1, -6, 6, -1, 6])) {
    const r = Math.hypot(x, z);
    const turn = (Math.atan2(z, x) / (2 * Math.PI)) * 4 + r * 0.42;
    const pale = turn - Math.floor(turn) < 0.5;
    if (r < 6.6) ctx.set(x, -1, z, pale ? "polished_andesite" : "stone_bricks");
  }
  ctx.fill({ x: -2, y: -1, z: -1, w: 5, h: 1, d: 3 }, "smooth_stone");
}

function chimes(ctx: BuildContext): void {
  for (const [x, length] of [
    [-2, 1],
    [-1, 2],
    [1, 3],
    [2, 1],
  ] as const) {
    const top = Math.abs(x) === 1 ? 7 : 6;
    for (let i = 0; i < length; i += 1)
      ctx.set(x, top - i, 0, ctx.mat.axis(CHAIN, "y"));
    if (x === 1) lantern(ctx, [x, top - length, 0], true);
    else ctx.set(x, top - length, 0, "bell[attachment=ceiling,facing=south]");
  }
}

export function moonGate(ctx: BuildContext): void {
  gate(ctx);
  paving(ctx);
  chimes(ctx);
  for (const [x, z, colour] of [
    [-5, 5, "orange"],
    [5, 5, "white"],
    [-5, -5, "white"],
    [5, -5, "orange"],
  ] as const) {
    ctx.set(x, 0, z, "stone_bricks");
    beam(ctx, [x, 1, z], [x, 4, z], "spruce_fence");
    ctx.set(x, 5, z, `${colour}_banner[rotation=${x > 0 ? "6" : "10"}]`);
  }
  // The keeper's seat; under it, the offerings.
  ctx.fill(
    { x: -1, y: 0, z: -6, w: 3, h: 1, d: 1 },
    "stone_brick_slab[type=top]",
  );
  ctx.set(0, 0, -6, "barrel[facing=south]");
  ctx.set(0, 1, -6, "white_carpet");
  lantern(ctx, [2, 0, -6], false);
  ctx.set(-2, 0, -6, "potted_azure_bluet");
}
