/**
 * The chart room: a navigator who never stopped mapping the sky. Charts on
 * the wall and the table, scrolls in the rack, and one loose floorboard.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { KEEL, STERN } from "./boat-hull.ts";
import { lamp } from "./yard.ts";

/** The plank lining at the back, and the cabin's first cell off the stern. */
const BACK = -5;
const AFT = STERN + 1;

export function chartRoom(ctx: BuildContext): void {
  boards(ctx);
  wallChart(ctx);
  chartTable(ctx);
  bunk(ctx);
  stove(ctx);
  instruments(ctx);
  // The loose board by the scroll rack, and what is under it.
  ctx.set(AFT, -2, BACK + 1, ctx.mat.block("chest", { facing: "east" }));
  ctx.set(
    AFT,
    -1,
    BACK + 1,
    ctx.mat.block("spruce_trapdoor", { facing: "east", half: "top" }),
  );
}

/** The floor, and boards over the inside of the painted strakes. */
function boards(ctx: BuildContext): void {
  const painted = (x: number, y: number, z: number): boolean =>
    /weathered_cut_copper|quartz/.test(ctx.get(x, y, z));
  for (const [x, y, z] of cellsIn([AFT, 0, BACK, 6, 5, 2])) {
    if (ctx.get(x, y, z) !== ctx.AIR) continue;
    if (y === 0)
      ctx.set(x, -1, z, x % 4 === 0 ? "dark_oak_planks" : "spruce_planks");
    if (painted(x, y, z - 1) || painted(x, y, z + 1) || painted(x + 1, y, z))
      ctx.set(x, y, z, "spruce_planks");
  }
}

/** A coast on parchment, and a red mark where the loose board is. */
const PAPER = "smooth_sandstone";
const LAND = "moss_block";
const SEA = "prismarine";
const CHART = [
  [PAPER, PAPER, LAND, LAND, SEA, SEA],
  [PAPER, LAND, LAND, LAND, SEA, SEA],
  ["red_terracotta", PAPER, LAND, SEA, SEA, SEA],
] as const;

/** A chart of the islands as big as the wall opposite the door. */
function wallChart(ctx: BuildContext): void {
  for (const [row, line] of CHART.entries())
    for (const [column, ink] of line.entries())
      ctx.set(AFT + column, 2 - row, BACK, ink);
}

/** Under the round window: a table of drawings, with carpets for finished sheets. */
function chartTable(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [x, z, sheet] of [
    [-1, 1, "white"],
    [0, 1, ""],
    [1, 1, "light_blue"],
    [-1, 0, ""],
    [0, 0, "lime"],
    [1, 0, ""],
  ] as const)
    if (sheet === "") ctx.set(x, 0, z, "cartography_table");
    else {
      ctx.set(x, 0, z, mat.block("dark_oak_slab", { type: "top" }));
      ctx.set(x, 1, z, `${sheet}_carpet`);
    }
}

/** A bunk run up into the bow. */
function bunk(ctx: BuildContext): void {
  for (const [x, part] of [
    [3, "foot"],
    [4, "head"],
  ] as const)
    ctx.set(x, 0, -2, ctx.mat.block("blue_bed", { part, facing: "east" }));
}

/** A stove on the back wall; its stack stops short of the keel. */
function stove(ctx: BuildContext): void {
  const [x, z] = [1, BACK + 1];
  ctx.set(x, 0, z, ctx.mat.block("furnace", { facing: "south", lit: "true" }));
  for (let y = 1; y <= 7; y += 1) ctx.set(x, y, z, "bricks");
}

function instruments(ctx: BuildContext): void {
  const { mat } = ctx;
  // Rolled charts, end on, with a lodestone on the rack.
  for (const [y, z] of [
    [0, -2],
    [1, -2],
    [0, -1],
    [1, -1],
    [0, 0],
  ] as const)
    ctx.set(AFT, y, z, mat.axis("stripped_birch_log", "x"));
  ctx.set(AFT, 1, 0, "lodestone");
  ctx.set(AFT, 0, 1, mat.block("lectern", { facing: "east" }));
  for (const [x, roof] of [
    [-3, 7],
    [3, 6],
  ] as const) {
    ctx.set(x, roof - 1, KEEL, mat.axis("iron_chain", "y"));
    lamp(ctx, [x, roof - 2, KEEL], true);
  }
  ctx.set(
    2,
    0,
    BACK + 1,
    mat.block("chiseled_bookshelf", {
      facing: "south",
      slot_0_occupied: "true",
      slot_1_occupied: "true",
      slot_4_occupied: "true",
    }),
  );
}
