/**
 * Root Hollow. Mount `inside`, radius 24, y -40 .. 33. Six seeds, all different.
 *
 * Origin: the centre, at the surface. The stump of a tree far larger than any
 * that grows now. Its hollow trunk is the way in (front, feet y 0). The route:
 * hall of rings, two rooms in the roots (feet y -9), a path that winds once
 * round the great cavern (feet y -17 .. -27), and the heart under it (feet
 * y -37) with the vault. The piece brings its own shell: no room touches the
 * local rock, so a cave, water or sand beside it cannot open into it.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { hideLights } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { arena } from "./lib/arena.ts";
import { brood } from "./lib/brood.ts";
import { crown } from "./lib/crown.ts";
import { dig } from "./lib/dig.ts";
import { fungus } from "./lib/fungus.ts";
import { hall } from "./lib/hall.ts";
import { heart } from "./lib/heart.ts";
import { dealPlan, mirrored } from "./lib/plan.ts";
import { nursery } from "./lib/nursery.ts";
import { sapWorks } from "./lib/sap-works.ts";
import { bothSides } from "./lib/side.ts";
import { lineRooms } from "./lib/shell.ts";
import { timber } from "./lib/timber.ts";

const ROOMS = { sap: sapWorks, nursery, fungus } as const;

const build = ((ctx) => {
  const plan = dealPlan(ctx);
  const t = timber(plan.flip ? mirrored(ctx) : ctx);
  const hollow = dig(plan.rooms);
  crown(t, plan.crown);
  lineRooms(t, hollow);
  hall(t);
  arena(t, hollow);
  for (const side of bothSides(t)) ROOMS[plan.rooms[side.index]](side);
  heart(t);
  brood(t);
  hideLights(ctx, [-24, -40, -24, 24, 34, 24]);
}) satisfies BuildProgram;
export default build;
