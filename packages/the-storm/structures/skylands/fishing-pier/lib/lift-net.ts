/** A great lift net on a leaning frame. The night's catch is still in it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  lantern,
  mastLadder,
  platform,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { boards, CHAIN, POST, RAIL, root } from "./timber.ts";

const SIDES = [-1, 1] as const;

function frame(ctx: BuildContext): void {
  for (const side of SIDES) {
    beam(ctx, [side * 4, 0, 0], [side * 4, 7, 5], POST);
    beam(ctx, [side * 4, 7, 5], [side * 4, 0, -5], "dark_oak_fence");
    beam(ctx, [side * 4, 0, 0], [side * 4, 7, 5], POST);
    ctx.fill({ x: side * 4, y: -2, z: -5, w: 1, h: 3, d: 1 }, "stone_bricks");
    for (let y = 6; y > -4; y -= 1)
      if (y !== -1) ctx.set(side * 3, y, 5, ctx.mat.axis(CHAIN, "y"));
    ctx.set(side * 3, -1, 5, ctx.mat.axis(CHAIN, "y"));
  }
  beam(ctx, [-5, 7, 5], [5, 7, 5], "stripped_dark_oak_log");
  lantern(ctx, [0, 6, 5], true);
}

function net(ctx: BuildContext): void {
  const at = { x: -4, y: -5, z: 4, w: 9, d: 3 };
  platform(ctx, at, {
    deck: "waxed_oxidized_copper_grate",
    rail: "waxed_oxidized_copper_bars",
    open: (x, z) => x === 0 && z === 4,
  });
  for (const x of [-4, 4])
    ctx.fill({ x, y: -5, z: 4, w: 1, h: 1, d: 3 }, "dark_oak_planks");
  ctx.set(2, -4, 5, "barrel[facing=up]");
  ctx.set(1, -4, 5, "tube_coral_block");
  ctx.set(-2, -4, 5, "wet_sponge");
}

/** The winch that raises the net: a drum on two posts, turned by its wheel. */
function winch(ctx: BuildContext): void {
  const axle = "stripped_dark_oak_log[axis=x]";
  for (const x of [1, 3])
    ctx.fill({ x, y: 0, z: -2, w: 1, h: 2, d: 1 }, "stripped_spruce_log");
  ctx.set(2, 1, -2, ctx.mat.axis(CHAIN, "x"));
  ctx.set(4, 1, -2, axle);
  porthole(ctx, [5, 1, -2], "x", axle);
}

export function liftNet(ctx: BuildContext): void {
  root(ctx, 3, 3);
  platform(
    ctx,
    { x: -4, y: -1, z: 0, w: 9, d: 4 },
    {
      deck: boards(ctx),
      rail: RAIL,
      open: (x, z) => z === 0 && Math.abs(x) < 4,
    },
  );
  frame(ctx);
  net(ctx);
  mastLadder(ctx, { x: 0, z: 2, top: -1, bottom: -4 }, POST);
  ctx.fill({ x: 0, y: -5, z: 1, w: 1, h: 1, d: 3 }, "dark_oak_planks");
  for (const x of [-1, 1]) {
    ctx.set(x, -5, 2, "dark_oak_planks");
    ctx.set(x, -5, 3, "dark_oak_planks");
    ctx.set(x, -4, 2, RAIL);
    ctx.set(x, -4, 3, RAIL);
  }
  // The winch, a seat, and the baskets.
  winch(ctx);
  ctx.set(-2, 0, -2, "composter");
  ctx.set(-3, 0, -2, "composter");
  ctx.set(-3, 1, -2, "spruce_trapdoor[half=bottom,facing=south]");
  ctx.set(3, 0, 1, "spruce_stairs[facing=east]");
}
