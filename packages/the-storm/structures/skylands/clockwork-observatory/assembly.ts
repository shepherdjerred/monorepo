/** Preview on a stand-in for high ground. NOT for export. */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { base } from "./lib/base.ts";
import { dome } from "./lib/dome.ts";
import { escapement } from "./lib/escapement.ts";
import { rings, SETS } from "./lib/rings.ts";
import { storey } from "./lib/storey.ts";

const build = ((ctx) => {
  base(ctx);
  storey(ctx, escapement);
  dome(ctx);
  rings(ctx, SETS.crossed);
  for (let i = 0; i < 55 * 55 * 9; i += 1) {
    const [x, y, z] = [
      (i % 55) - 27,
      -9 + Math.floor(i / 3025),
      (Math.floor(i / 55) % 55) - 27,
    ];
    if (ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, y === -1 ? "minecraft:grass_block" : "minecraft:stone");
  }
}) satisfies BuildProgram;
export default build;
