import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import { halberd, raised } from "./lib/arms.ts";
import { horned } from "./lib/heads.ts";
import { STANDING, standing } from "./lib/legs.ts";
import { torso } from "./lib/torso.ts";

/** Preview: a stand-in for the frost island. NOT for export. */
export function island(ctx: BuildContext): void {
  const lay = (x: number, y: number, z: number) => {
    if (ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, y === -1 ? "minecraft:snow_block" : "minecraft:stone");
  };
  for (let x = -32; x <= 32; x += 1)
    for (let z = -32; z <= 32; z += 1)
      for (let y = -9; y <= -1; y += 1) lay(x, y, z);
}

const build = ((ctx) => {
  standing(ctx);
  torso(ctx, STANDING);
  horned(ctx, STANDING);
  raised(ctx, STANDING);
  halberd(ctx, STANDING);
  island(ctx);
}) satisfies BuildProgram;
export default build;
