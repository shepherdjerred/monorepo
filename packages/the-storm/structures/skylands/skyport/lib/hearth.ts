/** The harbour hall's hearth, and the chimney that leans clear of its window. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Style } from "./style.ts";

/** The stack narrows at the jetty, then steps back from the round window. */
function inStack(x: number, y: number, z: number): boolean {
  if (y > 11) return x === -21 && z <= -24;
  if (z === -25) return false;
  return y <= 6 || x !== -22 || z === -23;
}

export function chimney(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([-22, -4, -25, -21, 20, -22]))
    if (inStack(x, y, z)) ctx.set(x, y, z, y > 17 ? "tuff_bricks" : s.stone);
  const weathering = mat.stairs(s.stoneStairs, { ascend: "right" });
  ctx.set(-22, 7, -24, weathering);
  ctx.set(-22, 7, -22, weathering);
  ctx.set(-22, 12, -23, weathering);
  const shoulder = mat.stairs(s.stoneStairs, { ascend: "back" });
  ctx.set(-21, 11, -22, shoulder);
  ctx.set(-21, 12, -23, shoulder);
  ctx.set(
    -21,
    11,
    -25,
    mat.stairs(s.stoneStairs, { ascend: "front", half: "top" }),
  );
  for (const z of [-25, -24]) ctx.set(-21, 21, z, "tuff_brick_wall");
}

/** A stone surround and a timber mantel, with the fire set back in it. */
export function hearth(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([-20, 2, -24, -20, 6, -22]))
    ctx.set(x, y, z, s.masonry);
  for (const z of [-24, -22])
    for (const y of [2, 3]) ctx.set(-19, y, z, s.masonry);
  ctx.set(-19, 2, -23, "campfire[lit=true]");
  ctx.set(-19, 3, -23, ctx.AIR);
  ctx.set(-18, 1, -23, "polished_andesite");
  ctx.set(-18, 1, -22, "polished_andesite");
  const shelf = mat.stairs("dark_oak_stairs", { ascend: "left", half: "top" });
  for (const z of [-24, -23, -22]) ctx.set(-19, 4, z, shelf);
  s.stand(-19, 5, -24);
  ctx.set(-19, 5, -22, "potted_fern");
  ctx.set(-19, 5, -23, "waxed_chiseled_copper");
}
