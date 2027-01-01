/** The stepped house: a tall glass hall on a cross of wings, one fallen in. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  door,
  prune,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BASE,
  bed,
  breakGlass,
  clump,
  GLASS,
  mossFloor,
  RIB,
  sprouts,
  vines,
} from "./jungle.ts";

type Hall = {
  x: number;
  z: number;
  w: number;
  d: number;
  /** Height of the walls; the glass roof climbs from there. */
  h: number;
  ridge: "x" | "z";
};
const TALL: Hall = { x: -4, z: -5, w: 9, d: 9, h: 9, ridge: "z" };
const WEST: Hall = { x: -10, z: -4, w: 7, d: 7, h: 4, ridge: "x" };
const EAST: Hall = { x: 4, z: -4, w: 7, d: 7, h: 4, ridge: "x" };
const PORCH: Hall = { x: -3, z: 3, w: 7, d: 7, h: 4, ridge: "z" };

/** What stands `across` from the ridge, `along` the hall and `y` up, if anything. */
function pane(at: Hall, across: number, along: number, y: number): string {
  const [wide, long] = at.ridge === "z" ? [at.w, at.d] : [at.d, at.w];
  const half = (wide - 1) / 2;
  const roof = y >= at.h && across === half - (y - at.h);
  const end = along === 0 || along === long - 1;
  if (!roof && !end && across < half) return "air";
  if (y < 1) return BASE;
  const bay = along % 3 === 0;
  const post = bay && across === half;
  const rafter = roof && (bay || across === 0);
  return post || rafter || y === at.h ? RIB : GLASS;
}

/** Copper frame, glass between, a stone course below. */
function hall(ctx: BuildContext, at: Hall): void {
  const { x, z, w, d, h, ridge } = at;
  const half = ((ridge === "z" ? w : d) - 1) / 2;
  for (const [i, y, k] of cellsIn([0, 0, 0, w - 1, h + half, d - 1])) {
    const [side, along] = ridge === "z" ? [i, k] : [k, i];
    const across = Math.abs(side - half);
    if (across <= half - Math.max(0, y - h))
      ctx.set(x + i, y, z + k, pane(at, across, along, y));
  }
}

/** The way from one hall into the next. */
function arch(
  ctx: BuildContext,
  x: number,
  z: number,
  across: "x" | "z",
): void {
  const wide =
    across === "x" ? { x: x - 1, z, w: 3, d: 1 } : { x, z: z - 1, w: 1, d: 3 };
  ctx.fill({ ...wide, y: 0, h: 3 }, ctx.AIR);
}

/** The front wing: bare ribs, and its roof on the floor. */
function ruin(ctx: BuildContext): void {
  const { x, z, w, d } = PORCH;
  for (const [cx, cy, cz] of cellsIn([x, 1, z + 1, x + w - 1, 8, z + d - 1]))
    if (ctx.get(cx, cy, cz) === `minecraft:${GLASS}` && (cx > 0 || cy > 4))
      ctx.set(cx, cy, cz, ctx.AIR);
  for (const [cx, cz] of [
    [1, 6],
    [2, 7],
    [2, 5],
  ] as const)
    ctx.set(cx, 0, cz, `${RIB}_slab[type=bottom]`);
  ctx.set(2, 0, 6, RIB);
}

export function crossHouse(ctx: BuildContext): void {
  for (const at of [TALL, WEST, EAST, PORCH])
    mossFloor(
      ctx,
      [at.x, 0, at.z, at.x + at.w - 1, 0, at.z + at.d - 1],
      "mud_bricks",
    );
  for (const at of [WEST, EAST, PORCH, TALL]) hall(ctx, at);
  arch(ctx, -4, -1, "z");
  arch(ctx, 4, -1, "z");
  arch(ctx, 0, 3, "x");
  ruin(ctx);
  ctx.fill({ x: -1, y: 0, z: 9, w: 3, h: 3, d: 1 }, RIB);
  door(ctx, [0, 0, 9], "front", "waxed_oxidized_copper_door");
  porthole(ctx, [0, 10, 3], "front");
  // Left, the potting room; right, the orchids; the hall is for one great fern.
  bed(ctx, { x: -9, z: -3, w: 5, d: 1 }, [
    "red_tulip",
    "allium",
    "fern",
    "azalea",
  ]);
  ctx.set(-9, 0, 1, "barrel[facing=up]");
  ctx.set(-8, 0, 1, "crafting_table");
  ctx.set(-8, 1, 1, "potted_allium");
  ctx.set(-7, 0, 1, "composter[level=4]");
  bed(ctx, { x: 6, z: -3, w: 4, d: 1 }, [
    "blue_orchid",
    "fern",
    "blue_orchid",
    "azalea",
  ]);
  bed(ctx, { x: 6, z: 1, w: 4, d: 1 }, [
    "fern",
    "blue_orchid",
    "flowering_azalea",
    "fern",
  ]);
  ctx.set(9, 0, -1, "chest[facing=west,type=single]");
  for (const x of [-7, 7]) lantern(ctx, [x, 6, -1], true);
  breakGlass(ctx, [-10, 1, -5, 10, 13, 9], [3, 11, -3], 5);
  bed(ctx, { x: -2, z: -4, w: 5, d: 4 }, [
    "fern",
    "azalea",
    "flowering_azalea",
    "fern",
  ]);
  beam(ctx, [0, 0, -3], [0, 9, -3], "jungle_wood");
  beam(ctx, [0, 7, -3], [4, 11, -3], "jungle_wood");
  beam(ctx, [0, 6, -3], [-3, 8, -2], "jungle_wood");
  clump(ctx, [5, 12, -3], [4, 2.4], true);
  clump(ctx, [0, 10, -3], [3.4, 2], true);
  clump(ctx, [-3, 9, -1], [2.2, 1.6], true);
  clump(ctx, [4, 1, 7], [3, 2], true);
  ctx.set(4, 0, 7, "jungle_wood");
  prune(ctx, [-11, 0, -11, 11, 16, 11]);
  for (const at of [TALL, WEST, EAST, PORCH])
    sprouts(ctx, [at.x, 0, at.z, at.x + at.w - 1, 0, at.z + at.d - 1]);
  vines(ctx, [-11, 1, -6, 11, 13, 10], 0.44);
}
