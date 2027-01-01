/** Preview of the whole keep. NOT for export into the world. */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import { cells } from "./lib/cells.ts";
import { crown } from "./lib/crown.ts";
import { gate } from "./lib/gate.ts";
import { hall } from "./lib/hall.ts";
import { shaftPart } from "./lib/shaft.ts";
import { tip } from "./lib/tip.ts";

/** A stand-in for the land, so the join with the uneven rock can be judged. */
function land(ctx: BuildContext): void {
  const rock = ctx.mat.noise(
    [
      ["deepslate", 6],
      ["cobbled_deepslate", 2],
      ["tuff", 1],
    ],
    { scale: 5 },
  );
  const column = (x: number, z: number, under: number) => {
    for (let y = under; y <= 31; y += 1) {
      if (ctx.get(x, y, z) !== ctx.KEEP) continue;
      ctx.set(x, y, z, y === 31 ? "grass_block" : y > 27 ? "dirt" : rock);
    }
  };
  for (let x = -32; x <= 32; x += 1) {
    for (let z = -32; z <= 32; z += 1) {
      const edge =
        Math.hypot(x, z) + ctx.noise(x, z, { scale: 9, salt: 1 }) * 6;
      if (edge > 34) continue;
      const underside =
        ctx.noise(x, z, { scale: 14, octaves: 3, salt: 4 }) * 12 - 5;
      column(x, z, Math.round(underside + Math.max(0, edge - 24) * 1.5));
    }
  }
}

const build = ((ctx) => {
  gate(ctx, 32);
  shaftPart(0)(ctx, 16);
  shaftPart(1)(ctx, 8);
  crown(ctx, 0);
  hall(ctx, -16);
  cells(ctx, -32);
  tip(ctx, -48);
  land(ctx);
}) satisfies BuildProgram;
export default build;
