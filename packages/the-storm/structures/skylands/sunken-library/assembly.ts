/** Preview of a whole library with three rooms. NOT for export. */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import { chart } from "./lib/chart.ts";
import { cistern } from "./lib/cistern.ts";
import { entrance } from "./lib/entrance.ts";
import { last } from "./lib/last.ts";
import { orrery } from "./lib/orrery.ts";

/** A stand-in for the desert that the library is dug into. */
function desert(ctx: BuildContext): void {
  const lay = (x: number, y: number, z: number) => {
    const sand = y > -5 ? "minecraft:sand" : "minecraft:sandstone";
    if (ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, sand);
  };
  for (let x = -32; x <= 32; x += 1)
    for (let z = -32; z <= 32; z += 1)
      for (let y = -46; y <= -1; y += 1) lay(x, y, z);
}

const build = ((ctx) => {
  entrance(ctx);
  cistern(ctx, { dy: -18 });
  orrery(ctx, { dy: -26, turned: true });
  chart(ctx, { dy: -34 });
  last(ctx, { dy: -42, turned: true });
  desert(ctx);
}) satisfies BuildProgram;
export default build;
