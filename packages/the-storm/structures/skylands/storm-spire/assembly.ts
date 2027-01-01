/** Preview of a whole spire with three middle storeys. NOT for export. */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import { base } from "./lib/base.ts";
import { bell } from "./lib/bell.ts";
import { cage } from "./lib/cage.ts";
import { coil } from "./lib/coil.ts";
import { summit } from "./lib/summit.ts";

/** A stand-in for the ground of the Stormfront island. */
function ground(ctx: BuildContext): void {
  const rock = ctx.mat.noise([
    ["tuff", 3],
    ["deepslate", 3],
    ["coarse_dirt", 2],
  ]);
  const lay = (x: number, y: number, z: number) => {
    if (ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, rock);
  };
  for (let x = -30; x <= 30; x += 1)
    for (let z = -30; z <= 30; z += 1)
      for (let y = -9; y <= -1; y += 1) lay(x, y, z);
}

const build = ((ctx) => {
  base(ctx);
  coil(ctx, 24);
  cage(ctx, 40);
  bell(ctx, 56);
  summit(ctx, 72);
  ground(ctx);
}) satisfies BuildProgram;
export default build;
