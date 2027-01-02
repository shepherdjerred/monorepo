/** What the village squares share: the program, and the roofs and benches. */
import { fitSolid } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import { bench, type Place, turns } from "./ground.ts";
import { choose } from "./home.ts";
import { safeLight } from "./lights.ts";
import type { Roof } from "./roofs.ts";
import type { Style } from "./style.ts";

export type Square = (place: Place) => void;

export const square =
  (
    style: (ctx: BuildContext) => Style,
    options: readonly Square[],
  ): BuildProgram =>
  (ctx) => {
    choose(ctx, options)({ ctx, palette: style(ctx).palette });
    safeLight(ctx, [-10, -4, -10, 10, 18, 10]);
  };

export function cover({ ctx, palette }: Place, roof: Roof): void {
  fitSolid(ctx, {
    bounds: [-6, 0, -6, 6, 18, 6],
    inside: (x, y, z) => {
      const top = roof.height(x, z);
      return y < top && y > top - roof.thick;
    },
    keep: (x, y, z) => ctx.get(x, y, z) === ctx.KEEP,
    kit: (x, _y, z) =>
      roof.trim(x + 0.5, z + 0.5) ? palette.trim : (roof.kit ?? palette.roof),
  });
}

/** A bench on each side, backs outwards. */
export function benches(place: Place, out: number): void {
  for (const [x, z, away] of turns([0, out])) bench(place, [x, z], away);
}
