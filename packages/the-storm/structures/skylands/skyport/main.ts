/**
 * Skyport: the arrival port on a temperate island's coast. Mount `edge`.
 *
 * Quay, harbour hall with beacon tower, Skywright's yard, market square, cargo
 * crane and two cantilevered piers. Land is z < 0; the piers reach z = 30.
 *
 * The Skywright NPC stands at (15, 0, -12), facing +z over the counter.
 * The airship part is placed with its origin at (19, 2, 28) in this frame.
 */
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { hall } from "./lib/hall.ts";
import { clutter, crane, market } from "./lib/market.ts";
import { onQuay, piers, quay } from "./lib/quay.ts";
import { createStyle } from "./lib/style.ts";
import { tower } from "./lib/tower.ts";
import { yard } from "./lib/yard.ts";

const skyport = ((ctx) => {
  const s = createStyle(ctx);
  quay(ctx, s);
  piers(ctx, s);
  hall(ctx, s);
  tower(ctx, s);
  yard(ctx, s);
  market(ctx, s);
  crane(ctx, s);
  clutter(ctx, s);
  // Whatever stands on the quay, and every room, is cleared of terrain.
  for (const [x, y, z] of cellsIn([-23, 0, -27, 23, 14, 3]))
    if (onQuay(x, z) && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, ctx.AIR);
}) satisfies BuildProgram;

export default skyport;
