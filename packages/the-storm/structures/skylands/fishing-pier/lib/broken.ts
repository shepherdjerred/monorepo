/** A pier with a cross-head. Half the head fell; the skiff below did not. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { fitSolid } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  planks,
  platform,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { boards, CHAIN, POST, RAIL, rodAndLine, root } from "./timber.ts";

function gateway(ctx: BuildContext): void {
  for (const x of [-3, 3]) {
    ctx.fill({ x, y: 0, z: -2, w: 1, h: 5, d: 1 }, POST);
    ctx.fill({ x, y: -4, z: -2, w: 1, h: 4, d: 1 }, "stone_bricks");
  }
  beam(ctx, [-4, 4, -2], [4, 4, -2], "stripped_dark_oak_log");
  ctx.fill(
    { x: -1, y: 5, z: -2, w: 3, h: 1, d: 1 },
    "waxed_oxidized_cut_copper",
  );
  ctx.set(0, 6, -2, "waxed_oxidized_cut_copper_slab[type=bottom]");
  for (const side of [-1, 1]) {
    const ascend = side < 0 ? "right" : "left";
    ctx.set(
      side * 2,
      5,
      -2,
      ctx.mat.stairs("waxed_oxidized_cut_copper_stairs", { ascend }),
    );
    ctx.fill(
      { x: side < 0 ? -4 : 3, y: 5, z: -2, w: 2, h: 1, d: 1 },
      "waxed_oxidized_cut_copper_slab[type=bottom]",
    );
    lantern(ctx, [side * 4, 3, -2], true);
  }
}

/** How far inside the skiff's planks a point is. */
function hull(x: number, y: number, z: number): number {
  const along = Math.max(0, 1 - Math.abs((z - 3.5) / 3.4) ** 2.4);
  return 1.55 * along * (0.72 + (y + 8) * 0.16) - Math.abs(x + 4.5);
}

/** A skiff slung under the whole side, with the fisher's savings aboard. */
function skiff(ctx: BuildContext): void {
  fitSolid(ctx, {
    bounds: [-6, -8, 0, -4, -7, 6],
    inside: (x, y, z) => hull(x, y, z) > 0,
    kit: (_x, y) => (y === -7 ? planks("spruce") : planks("dark_oak")),
  });
  for (const z of [2, 3, 4]) ctx.set(-5, -7, z, ctx.AIR);
  ctx.set(-5, -7, 1, "chest[facing=south,type=single]");
  ctx.set(-5, -7, 5, "spruce_slab[type=bottom]");
  for (const z of [0, 6])
    for (let y = -6; y < -1; y += 1)
      if (ctx.get(-5, y, z) === ctx.KEEP)
        ctx.set(-5, y, z, ctx.mat.axis(CHAIN, "y"));
}

export function brokenPier(ctx: BuildContext): void {
  root(ctx, 2, 3);
  platform(
    ctx,
    { x: -6, y: -1, z: 3, w: 10, d: 3 },
    {
      deck: boards(ctx),
      rail: RAIL,
      open: (x, z) => z === 3 && Math.abs(x) < 2,
    },
  );
  platform(
    ctx,
    { x: -2, y: -1, z: 0, w: 5, d: 3 },
    { deck: boards(ctx), rail: RAIL, open: (x) => Math.abs(x) < 2 },
  );
  // The break: splintered ends, and someone's rope across the gap.
  ctx.set(3, -1, 5, "spruce_slab[type=top]");
  ctx.set(
    4,
    -1,
    4,
    ctx.mat.stairs("spruce_stairs", { ascend: "left", half: "top" }),
  );
  ctx.fill({ x: 4, y: -5, z: 3, w: 2, h: 1, d: 3 }, "spruce_slab[type=bottom]");
  ctx.fill({ x: 4, y: -4, z: 4, w: 1, h: 3, d: 1 }, ctx.mat.axis(CHAIN, "y"));
  ctx.set(
    6,
    -5,
    4,
    ctx.mat.stairs("spruce_stairs", { ascend: "left", half: "top" }),
  );
  // Outer beam, so the head is carried and not just stuck on.
  beam(ctx, [-6, -2, 4], [3, -2, 4], "stripped_dark_oak_log");
  // Low enough under the deck that nobody walks out on it.
  ctx.fill(
    { x: -5, y: -2, z: 0, w: 4, h: 1, d: 1 },
    "stripped_dark_oak_log[axis=x]",
  );
  skiff(ctx);
  mastLadder(ctx, { x: -5, z: 4, top: -1, bottom: -6 }, POST);
  ctx.set(-5, -7, 3, POST);
  ctx.set(-5, -7, 4, "ladder[facing=south]");
  ctx.set(-5, 0, 3, RAIL);
  for (const x of [-4, -2, 0, 2])
    rodAndLine(ctx, [x, 5], 3 + (Math.abs(x * 3) % 5));
  ctx.set(-5, -1, 6, "stripped_dark_oak_log[axis=z]");
  gateway(ctx);
  // Racks for drying, on the land side.
  ctx.fill({ x: 3, y: -4, z: -3, w: 3, h: 3, d: 1 }, "stone_bricks");
  ctx.fill({ x: 3, y: -1, z: -3, w: 3, h: 1, d: 1 }, boards(ctx));
  ctx.set(3, 0, -3, RAIL);
  ctx.set(5, 0, -3, RAIL);
  for (const x of [3, 4, 5]) ctx.set(x, 1, -3, "spruce_slab[type=bottom]");
  ctx.set(-2, 0, -3, "composter");
}
