/** The navigator's yard: survey flags, a sky-glass and the fallen mast. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { lamp } from "./yard.ts";

export function lookout(ctx: BuildContext): void {
  const { mat } = ctx;
  // Her mast, snapped off and dropped across the grass with its sail.
  for (let x = 2; x <= 6; x += 1)
    ctx.set(x, 0, 5, mat.axis("stripped_spruce_log", "x"));
  ctx.set(5, 0, 4, "spruce_fence");
  ctx.set(5, 0, 6, "spruce_fence");
  for (const [x, z] of [
    [3, 6],
    [4, 6],
    [2, 6],
    [4, 4],
  ] as const)
    ctx.set(x, 0, z, "white_carpet");
  for (const x of [3, 4]) ctx.set(x, 1, 5, "white_carpet");
  lamp(ctx, [6, 1, 5], false);
  // A brass glass on a post, aimed at the next island.
  ctx.set(-5, 0, 5, "spruce_fence");
  ctx.set(-5, 1, 5, mat.block("waxed_lightning_rod", { facing: "south" }));
  // Survey flags.
  for (const [x, z, rotation] of [
    [-7, 4, 2],
    [7, 3, 14],
  ] as const)
    ctx.set(
      x,
      0,
      z,
      mat.block("red_banner", { rotation: rotation.toString() }),
    );
}
