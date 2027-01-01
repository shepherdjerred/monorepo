/** A straight pier and its shack. The good catch is kept on the lower stage. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  gable,
  lantern,
  mastLadder,
  platform,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  boards,
  CHAIN,
  PATINA,
  POST,
  RAIL,
  rodAndLine,
  root,
} from "./timber.ts";

function shack(ctx: BuildContext): void {
  const at = { x: -5, z: -5, w: 5, d: 5 };
  ctx.fill({ ...at, y: -4, h: 3 }, "stone_bricks");
  ctx.fill({ ...at, y: -1, h: 1 }, "stone_bricks");
  ctx.fill({ ...at, y: 0, h: 3 }, "calcite");
  ctx.fill({ ...at, y: 0, h: 1 }, "stone_bricks");
  ctx.fill({ x: -4, y: -1, z: -4, w: 3, h: 1, d: 3 }, "spruce_planks");
  ctx.fill({ x: -4, y: 0, z: -4, w: 3, h: 3, d: 3 }, ctx.AIR);
  for (const x of [-5, -1])
    for (const z of [-5, -1]) ctx.fill({ x, y: 0, z, w: 1, h: 3, d: 1 }, POST);
  gable(ctx, { ...at, y: 3 }, { ridge: "z", kit: PATINA, infill: "calcite" });
  porthole(ctx, [-3, 2, -1], "front");
  ctx.set(-5, 1, -3, "glass_pane");
  ctx.set(-3, 1, -5, "glass_pane");
  ctx.set(-1, 0, -3, "spruce_door[facing=west,half=lower]");
  ctx.set(-1, 1, -3, "spruce_door[facing=west,half=upper]");
  ctx.set(-4, 0, -3, "blue_bed[facing=north,part=foot]");
  ctx.set(-4, 0, -4, "blue_bed[facing=north,part=head]");
  ctx.set(-2, 0, -4, "smoker[facing=south,lit=false]");
  ctx.set(-3, 0, -2, "spruce_slab[type=top]");
  ctx.set(-3, 1, -2, "potted_fern");
  ctx.fill(
    { x: -5, y: 3, z: -3, w: 5, h: 1, d: 1 },
    "stripped_spruce_log[axis=x]",
  );
  lantern(ctx, [-3, 2, -3], true);
}

export function straightPier(ctx: BuildContext): void {
  root(ctx, 2, 5);
  platform(
    ctx,
    { x: -2, y: -1, z: 0, w: 5, d: 6 },
    {
      deck: boards(ctx),
      rail: RAIL,
      open: (x, z) => z === 0 && Math.abs(x) < 2,
    },
  );
  // The lower stage, where the lines are hauled in.
  platform(
    ctx,
    { x: -1, y: -7, z: 1, w: 4, d: 5 },
    { deck: boards(ctx), rail: RAIL, open: () => false },
  );
  mastLadder(ctx, { x: 1, z: 3, top: -1, bottom: -6 }, POST);
  for (const x of [-1, 2])
    for (let y = -5; y < -1; y += 1) ctx.set(x, y, 5, ctx.mat.axis(CHAIN, "y"));
  ctx.set(0, -6, 2, "barrel[facing=up]");
  ctx.set(0, -6, 4, "composter");
  ctx.set(0, -2, 3, "spruce_planks");
  lantern(ctx, [0, -3, 3], true);
  rodAndLine(ctx, [-1, 5], 7);
  rodAndLine(ctx, [1, 5], 5);
  ctx.set(-1, 0, 3, "spruce_stairs[facing=north]");
  ctx.set(-1, 0, 4, ctx.AIR);
  ctx.fill({ x: 2, y: 0, z: 0, w: 1, h: 3, d: 1 }, POST);
  ctx.set(2, 3, 0, "waxed_oxidized_cut_copper_slab[type=bottom]");
  ctx.set(1, 2, 0, "stripped_spruce_log[axis=x]");
  lantern(ctx, [1, 1, 0], true);
  shack(ctx);
}
