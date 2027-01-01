/**
 * An open pit in steps, each a way down to the next. At the bottom a low adit
 * goes in after the vein, to a room only the last digger knew.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { CHAIN, dig, faceRock, roofLamp, timberSet } from "./rock.ts";

/** Outer edge of each step, and how far down its floor is. */
const STEPS = [
  [8.8, 2],
  [7.2, 4],
  [5.6, 6],
  [4, 8],
] as const;
const FLOOR = -8;
const ADIT = FLOOR - 3;

const square = (x: number, z: number): number =>
  Math.max(Math.abs(x), Math.abs(z), (Math.abs(x) + Math.abs(z)) * 0.72);

function pit(ctx: BuildContext): void {
  for (const [edge, down] of STEPS)
    dig(ctx, [-9, -down, -9, 9, -1, 9], (x, _y, z) => square(x, z) < edge);
  // Three steps down into the adit, so there is rock over its roof.
  for (const i of [1, 2, 3]) dig(ctx, [1 + i, FLOOR - i, -1, 1 + i, FLOOR, 1]);
  dig(ctx, [5, ADIT, -1, 9, ADIT + 2, 1]);
  dig(
    ctx,
    [3, ADIT, 1, 9, ADIT + 3, 8],
    (x, _y, z) => Math.hypot(x - 6.5, z - 4.5) < 3.3,
  );
  // The pit floor is cut once more where the vein dipped.
  dig(ctx, [-2, FLOOR - 1, -2, 0, FLOOR - 1, 0]);
}

/** Stairs down the south side, then round the pit, two blocks at a time. */
function ways(ctx: BuildContext): void {
  const flights = [
    { x: 0, z: 9, top: 0, dx: 0, dz: -1, ascend: "front" },
    { x: -7, z: 0, top: -2, dx: 1, dz: 0, ascend: "left" },
    { x: 0, z: -6, top: -4, dx: 0, dz: 1, ascend: "back" },
    { x: 4, z: -1, top: -6, dx: -1, dz: 0, ascend: "right" },
  ] as const;
  for (const { x, z, top, dx, dz, ascend } of flights) {
    const stair = ctx.mat.stairs("cobblestone_stairs", { ascend });
    const [w, d] = dx === 0 ? [3, 1] : [1, 3];
    const left = dx === 0 ? x - 1 : x;
    const back = dz === 0 ? z - 1 : z;
    for (const i of [0, 1]) {
      const at = { x: left + dx * i, z: back + dz * i, w, d };
      ctx.fill({ ...at, y: top - 1 - i, h: 3 }, ctx.AIR);
      ctx.fill({ ...at, y: top - 1 - i, h: 1 }, stair);
      if (i === 0) ctx.fill({ ...at, y: top - 2, h: 1 }, "cobblestone");
    }
  }
}

function crane(ctx: BuildContext): void {
  ctx.fill({ x: -10, y: -4, z: -2, w: 2, h: 4, d: 3 }, "stone_bricks");
  ctx.fill(
    { x: -9, y: 0, z: -1, w: 1, h: 8, d: 1 },
    "stripped_spruce_log[axis=y]",
  );
  beam(ctx, [-10, 8, -1], [0, 8, -1], "stripped_dark_oak_log");
  beam(ctx, [-8, 5, -1], [-6, 7, -1], "dark_oak_log");
  ctx.set(-10, 7, -1, "polished_andesite");
  ctx.set(-10, 6, -1, "polished_andesite_slab[type=top]");
  // The rope runs over a small pulley at the end of the jib.
  ctx.set(0, 7, -1, "grindstone[face=ceiling,facing=south]");
  for (let y = 6; y > -5; y -= 1) ctx.set(0, y, -1, ctx.mat.axis(CHAIN, "y"));
  ctx.set(0, -5, -1, "cobblestone");
  lantern(ctx, [-6, 6, -1], true);
  ctx.fill({ x: -9, y: 0, z: -2, w: 1, h: 2, d: 1 }, "ladder[facing=north]");
}

function rim(ctx: BuildContext): void {
  // Posts round the edge, with a way in on the south side.
  for (const [x, , z] of cellsIn([-10, 0, -10, 10, 0, 10])) {
    const r = square(x, z);
    const gate = z > 6 && Math.abs(x) < 2;
    const edge = !gate && r >= 8.8 && r < 9.8;
    if (edge && ctx.get(x, 0, z) === ctx.KEEP)
      ctx.set(x, 0, z, "cobblestone_wall");
  }
  for (const x of [-2, 2]) {
    ctx.fill({ x, y: -2, z: 9, w: 1, h: 2, d: 1 }, "stone_bricks");
    ctx.fill({ x, y: 0, z: 9, w: 1, h: 2, d: 1 }, "stone_bricks");
    lantern(ctx, [x, 2, 9], false);
  }
}

function adit(ctx: BuildContext): void {
  for (const i of [1, 2, 3])
    for (const z of [-1, 0, 1])
      ctx.set(1 + i, FLOOR - i, z, "cobblestone_stairs[facing=west]");
  timberSet(ctx, [6, ADIT, 0], "z");
  timberSet(ctx, [9, ADIT, 0], "z");
  roofLamp(ctx, 7, ADIT + 3, 4);
  ctx.set(8, ADIT, 6, "chest[facing=north,type=single]");
  ctx.set(7, ADIT, 7, "copper_ore");
  ctx.set(6, ADIT + 1, 8, "copper_ore");
  ctx.set(7, ADIT + 1, 8, "copper_ore");
  ctx.set(4, ADIT, 4, "hay_block[axis=x]");
  ctx.set(4, ADIT, 5, "hay_block[axis=x]");
  for (const [x, y, z] of [
    [-4, -4, 5],
    [5, -4, -5],
    [-3, FLOOR, 2],
    [-6, -2, -6],
    [6, -2, 6],
  ] as const)
    if (ctx.get(x, y, z) === ctx.AIR && ctx.get(x, y - 1, z) !== ctx.AIR)
      lantern(ctx, [x, y, z], false);
  ctx.set(1, FLOOR, 2, "cauldron");
  ctx.set(-3, FLOOR, -2, "barrel[facing=up]");
}

export function quarry(ctx: BuildContext): void {
  pit(ctx);
  ways(ctx);
  faceRock(ctx, 9);
  rim(ctx);
  crane(ctx);
  adit(ctx);
}
