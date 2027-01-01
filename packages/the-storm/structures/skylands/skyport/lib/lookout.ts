/** What the climb is for: a great telescope, and the chart it has filled. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { GALLERY, put } from "./octagon.ts";
import type { Style } from "./style.ts";

/** Standing height on the gallery. */
const Y = GALLERY + 1;

export function lookout(ctx: BuildContext, s: Style): void {
  telescope(ctx, s);
  chartTable(ctx);
  watchSeat(ctx);
}

/** A brass telescope on a pillar, run out over the rail toward open sky. */
function telescope(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  put(ctx, [0, Y, 5], mat.axis(s.dark, "y"));
  put(
    ctx,
    [0, Y + 1, 4],
    mat.block("waxed_copper_trapdoor", { facing: "north", open: "true" }),
  );
  put(ctx, [0, Y + 1, 5], "waxed_cut_copper");
  put(ctx, [0, Y + 1, 6], mat.axis("stripped_dark_oak_log", "z"));
  put(ctx, [0, Y + 1, 7], "waxed_copper_block");
  put(ctx, [0, Y + 1, 8], "light_blue_stained_glass");
  for (const dx of [-1, 1])
    put(
      ctx,
      [dx, Y, 5],
      mat.stairs("dark_oak_stairs", { ascend: dx < 0 ? "right" : "left" }),
    );
}

/** Chart table, with the keeper's logs on a shelf beside it. */
function chartTable(ctx: BuildContext): void {
  const { mat } = ctx;
  put(ctx, [3, Y, 5], "cartography_table");
  put(
    ctx,
    [2, Y, 5],
    mat.stairs("dark_oak_stairs", { ascend: "front", half: "top" }),
  );
  put(ctx, [2, Y + 1, 5], "candle[candles=3,lit=true]");
  put(ctx, [-2, Y, 5], mat.block("chiseled_bookshelf", { facing: "north" }));
  put(ctx, [-3, Y, 5], mat.block("chest", { facing: "north" }));
}

/** A bench under the lamp on the landward side, for the other view. */
function watchSeat(ctx: BuildContext): void {
  for (const dx of [-1, 0, 1])
    put(ctx, [dx, Y, -5], ctx.mat.stairs("spruce_stairs", { ascend: "front" }));
}
