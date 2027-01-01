/** A gate hung with bells. Every traveller adds one. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  cutCopper,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const PATINA = cutCopper("waxed_oxidized");
const CHAIN = "waxed_oxidized_copper_chain";
const SIDES = [-1, 1] as const;

function posts(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const side of SIDES) {
    const x = side * 4;
    ctx.fill({ x: x - 1, y: 0, z: -1, w: 3, h: 1, d: 3 }, "stone_bricks");
    for (const [dx, dz, ascend] of [
      [-1, 0, "right"],
      [1, 0, "left"],
      [0, -1, "front"],
      [0, 1, "back"],
    ] as const)
      ctx.set(x + dx, 1, dz, mat.stairs("stone_brick_stairs", { ascend }));
    beam(ctx, [x, 1, 0], [x, 10, 0], "stripped_spruce_log");
    // A slim brace front and back keeps the gate up in a gale.
    for (const z of SIDES) {
      beam(ctx, [x, 2, z], [x, 4, z], "spruce_fence");
      ctx.set(
        x,
        5,
        z,
        mat.stairs("dark_oak_stairs", {
          ascend: z < 0 ? "front" : "back",
          half: "top",
        }),
      );
    }
  }
}

function lintels(ctx: BuildContext): void {
  beam(ctx, [-6, 7, 0], [6, 7, 0], "stripped_dark_oak_log");
  beam(ctx, [-5, 11, 0], [5, 11, 0], "stripped_dark_oak_log");
  // A boarded panel between the beams, with the ring let into it.
  ctx.fill({ x: -3, y: 8, z: 0, w: 7, h: 3, d: 1 }, "calcite");
  for (const side of SIDES)
    ctx.fill({ x: side * 3, y: 8, z: 0, w: 1, h: 3, d: 1 }, "dark_oak_planks");
  porthole(ctx, [0, 9, 0], "front");
}

/** A little copper roof whose ends turn up. */
function roof(ctx: BuildContext): void {
  const { mat } = ctx;
  for (let x = -6; x <= 6; x += 1) {
    const y = Math.abs(x) > 4 ? 12 : 11;
    for (const z of SIDES)
      ctx.set(
        x,
        y,
        z,
        mat.stairs(PATINA.stairs, {
          ascend: z < 0 ? "front" : "back",
        }),
      );
    ctx.set(x, y + 1, 0, PATINA.slab);
    if (y === 12) ctx.set(x, 12, 0, PATINA.full);
  }
  for (const side of SIDES) {
    const ascend = side < 0 ? "left" : "right";
    ctx.set(side * 7, 13, 0, mat.stairs(PATINA.stairs, { ascend }));
    ctx.set(
      side * 7,
      12,
      0,
      mat.stairs(PATINA.stairs, {
        ascend: side < 0 ? "right" : "left",
        half: "top",
      }),
    );
  }
}

export function chimeGate(ctx: BuildContext): void {
  const { mat } = ctx;
  posts(ctx);
  lintels(ctx);
  roof(ctx);
  const drops: readonly (readonly [x: number, length: number])[] = [
    [-2, 1],
    [-1, 3],
    [1, 2],
    [2, 0],
  ];
  for (const [x, length] of drops) {
    for (let i = 0; i < length; i += 1)
      ctx.set(x, 6 - i, 0, mat.axis(CHAIN, "y"));
    ctx.set(x, 6 - length, 0, "bell[attachment=ceiling,facing=south]");
  }
  for (const x of [-5, 5]) lantern(ctx, [x, 6, 0], true);
  // A paved way through, and the altar at the end of it.
  for (let z = -5; z <= 5; z += 1)
    for (let x = -1; x <= 1; x += 1)
      if (x === 0 || ctx.noise(x * 4, z * 3, { scale: 2 }) < 0.64)
        ctx.set(x, -1, z, "stone_bricks");
  ctx.fill({ x: -2, y: 0, z: -6, w: 5, h: 1, d: 2 }, "calcite");
  ctx.set(0, 0, -5, "barrel[facing=south]");
  ctx.fill(
    { x: -2, y: 1, z: -6, w: 5, h: 1, d: 2 },
    "stone_brick_slab[type=bottom]",
  );
  ctx.set(-2, 1, -6, "calcite");
  ctx.set(2, 1, -6, "calcite");
  ctx.set(-2, 2, -6, "white_candle[candles=3,lit=true]");
  ctx.set(2, 2, -6, "white_candle[candles=2,lit=true]");
  ctx.set(2, 0, -3, "decorated_pot");
}
