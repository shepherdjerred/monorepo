/**
 * A winding house over an incline. The rails run down to a cavern of ore, and
 * the last cart never came up.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  cutCopper,
  gable,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { dig, faceRock, POST, roofLamp } from "./rock.ts";

/** The incline goes down along -z from here, one block for each block on. */
const MOUTH = 3;
const FLOOR = -11;
const END = MOUTH + FLOOR;

function cuttings(ctx: BuildContext): void {
  for (let z = MOUTH; z > END; z -= 1) {
    const y = z - MOUTH - 1;
    dig(ctx, [-1, y, z, 1, Math.min(-1, y + 3), z]);
  }
  dig(ctx, [-1, FLOOR, -10 + 1, 1, FLOOR + 2, END + 1]);
  dig(ctx, [-9, FLOOR - 1, -9, 9, FLOOR + 6, 6], (x, y, z) => {
    const up = (y - FLOOR) / 6;
    return (
      y >= FLOOR && ((x - 5) / 4.4) ** 2 + ((z + 3) / 5.8) ** 2 + up ** 2 < 1
    );
  });
  // Level ground at the foot, as wide as the way on into the cavern.
  dig(ctx, [-1, FLOOR, END - 1, 3, FLOOR + 2, END + 3]);
}

function foundation(ctx: BuildContext): void {
  for (const x of [-4, 4])
    ctx.fill({ x, y: -4, z: -2, w: 1, h: 4, d: 9 }, "stone_bricks");
  for (const z of [-2, 6])
    ctx.fill({ x: -4, y: -4, z, w: 9, h: 4, d: 1 }, "stone_bricks");
}

function house(ctx: BuildContext): void {
  const at = { x: -4, z: -2, w: 9, d: 9 };
  ctx.fill({ ...at, y: 0, h: 4 }, "calcite");
  ctx.fill({ ...at, y: 0, h: 1 }, "stone_bricks");
  ctx.fill({ x: -3, y: 0, z: -1, w: 7, h: 4, d: 7 }, ctx.AIR);
  for (const x of [-4, 4])
    for (const z of [-2, 6]) ctx.fill({ x, y: 0, z, w: 1, h: 4, d: 1 }, POST);
  gable(
    ctx,
    { ...at, y: 4 },
    { ridge: "z", kit: cutCopper("waxed_oxidized"), infill: "spruce_planks" },
  );
  // Floor left and right of the incline, and its rail.
  for (let z = -1; z <= 5; z += 1)
    for (let x = -3; x <= 3; x += 1)
      if (Math.abs(x) > 1 || z > MOUTH) ctx.set(x, -1, z, "spruce_planks");
  for (let z = -1; z <= MOUTH - 1; z += 1)
    for (const x of [-2, 2]) ctx.set(x, 0, z, "spruce_fence");
  ctx.fill({ x: -1, y: 0, z: 6, w: 3, h: 3, d: 1 }, ctx.AIR);
  ctx.fill({ x: -1, y: -1, z: 6, w: 3, h: 1, d: 1 }, "stone_bricks");
  beam(ctx, [-2, 3, 6], [2, 3, 6], "stripped_dark_oak_log");
  porthole(ctx, [0, 5, 6], "front");
  for (const x of [-4, 4]) {
    ctx.fill({ x, y: 1, z: 1, w: 1, h: 2, d: 3 }, "glass_pane");
  }
  ctx.fill({ x: -1, y: 1, z: -2, w: 3, h: 2, d: 1 }, "glass_pane");
}

function winding(ctx: BuildContext): void {
  // The drum stands on a beam across the house; its rope goes down the rails.
  beam(ctx, [-4, 4, 0], [4, 4, 0], "stripped_dark_oak_log");
  ctx.fill(
    { x: -1, y: 3, z: 0, w: 3, h: 1, d: 1 },
    "waxed_oxidized_copper_chain[axis=x]",
  );
  beam(ctx, [-4, 4, 4], [4, 4, 4], "stripped_dark_oak_log");
  lantern(ctx, [0, 3, 4], true);
  ctx.set(3, 0, 5, "crafting_table");
  ctx.set(3, 0, 4, "grindstone[face=floor,facing=west]");
  ctx.set(-3, 0, 5, "barrel[facing=up]");
  ctx.set(-3, 0, 4, "spruce_stairs[facing=west]");
  ctx.set(-3, 0, 1, "blast_furnace[facing=east,lit=false]");
}

function incline(ctx: BuildContext): void {
  for (let z = MOUTH; z > END; z -= 1) {
    const y = z - MOUTH - 1;
    ctx.fill({ x: -1, y: y - 1, z, w: 3, h: 1, d: 1 }, "cobblestone");
    // Steps two wide for the miners, and the track beside them.
    ctx.fill(
      { x: -1, y, z, w: 2, h: 1, d: 1 },
      "cobblestone_stairs[facing=south]",
    );
    ctx.set(1, y, z, "rail[shape=ascending_south]");
  }
  for (const z of [-3, -6]) roofLamp(ctx, 1, z - MOUTH + 2, z);
  ctx.set(1, FLOOR, END, "rail[shape=north_south]");
}

function cavern(ctx: BuildContext): void {
  roofLamp(ctx, 5, FLOOR + 4, -2);
  roofLamp(ctx, 6, FLOOR + 3, -6);
  // The last timber set stands in the walls, clear of the landing.
  for (const x of [-2, 4])
    ctx.fill({ x, y: FLOOR, z: END, w: 1, h: 3, d: 1 }, POST);
  beam(ctx, [-2, FLOOR + 3, END], [4, FLOOR + 3, END], "stripped_dark_oak_log");
  ctx.fill({ x: 4, y: FLOOR, z: -4, w: 2, h: 1, d: 2 }, "cobblestone");
  ctx.set(4, FLOOR + 1, -4, "cobblestone");
  ctx.set(5, FLOOR, -2, "andesite");
  ctx.set(8, FLOOR, -3, "chest[facing=west,type=single]");
  ctx.set(7, FLOOR, 0, "cauldron");
  // A scaffold up to the best of the seam.
  for (const [x, z] of [
    [7, -6],
    [7, -5],
  ] as const)
    ctx.fill(
      { x, y: FLOOR, z, w: 1, h: 2, d: 1 },
      "scaffolding[distance=0,bottom=false]",
    );
}

export function inclineMine(ctx: BuildContext): void {
  foundation(ctx);
  cuttings(ctx);
  faceRock(ctx, 12);
  house(ctx);
  winding(ctx);
  incline(ctx);
  cavern(ctx);
}
