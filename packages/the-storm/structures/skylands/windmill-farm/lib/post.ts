/** The post mill: a whole wooden house that turns to face the wind. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  arms,
  room,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  gable,
  lantern,
  mastLadder,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  barn,
  CARROT,
  cart,
  DARK,
  field,
  millstones,
  PATINA,
  POST,
  scarecrow,
  WHEAT,
} from "./yard.ts";

const Z = -5;
const FLOOR = 7;
const HUB = 16;

function trestle(ctx: BuildContext): void {
  for (const [dx, dz] of [
    [-4, -4],
    [4, -4],
    [-4, 4],
    [4, 4],
  ] as const) {
    ctx.fill(
      {
        x: dx - (dx < 0 ? 1 : 0),
        y: 0,
        z: Z + dz - (dz < 0 ? 1 : 0),
        w: 2,
        h: 1,
        d: 2,
      },
      "stone_bricks",
    );
    beam(ctx, [dx, 1, Z + dz], [Math.sign(dx), 6, Z + Math.sign(dz)], DARK);
  }
  ctx.fill(
    { x: -1, y: 6, z: Z - 1, w: 3, h: 1, d: 3 },
    ctx.mat.axis(DARK, "x"),
  );
  ctx.set(0, 6, Z + 1, ctx.AIR);
  mastLadder(ctx, { x: 0, z: Z + 1, top: FLOOR, bottom: 0 }, POST);
}

function house(ctx: BuildContext): void {
  const at = { x: -3, z: Z - 4, w: 7, d: 9 };
  room(
    ctx,
    { ...at, y: FLOOR + 1, h: 9 },
    { wall: "spruce_planks", floor: "dark_oak_planks", post: POST },
  );
  ctx.set(0, FLOOR, Z + 1, "ladder[facing=south]");
  // Two bands of pale boarding break up the height.
  for (const y of [FLOOR + 4, FLOOR + 9])
    for (const x of [-3, 3]) beam(ctx, [x, y, Z - 3], [x, y, Z + 3], DARK);
  ctx.fill(
    { x: -2, y: FLOOR + 5, z: Z - 3, w: 5, h: 1, d: 7 },
    "spruce_planks",
  );
  gable(
    ctx,
    { ...at, y: FLOOR + 10 },
    { ridge: "z", kit: PATINA, infill: "calcite" },
  );
  for (const x of [-3, 3]) {
    ctx.fill({ x, y: FLOOR + 2, z: Z - 1, w: 1, h: 2, d: 3 }, "glass_pane");
    ctx.fill({ x, y: FLOOR + 7, z: Z, w: 1, h: 1, d: 1 }, "glass_pane");
  }
  porthole(ctx, [0, FLOOR + 3, Z - 4], "back");
  // The tail pole, which a man can push to bring the house round.
  beam(ctx, [0, FLOOR - 1, Z - 2], [0, FLOOR - 1, Z - 4], POST);
  beam(ctx, [0, FLOOR - 1, Z - 5], [0, 1, Z - 9], POST);
  ctx.set(0, 0, Z - 9, "grindstone[face=floor,facing=south]");
}

function works(ctx: BuildContext): void {
  beam(ctx, [0, HUB, Z - 2], [0, HUB, Z + 6], DARK);
  millstones(ctx, [0, FLOOR + 6, Z], HUB - 1);
  arms(
    ctx,
    [0, HUB, Z + 6],
    { angles: [45, 135, 225, 315], from: 3, to: 13 },
    {
      spar: DARK,
      width: () => 3.2,
      cloth: (along) =>
        along > 7 && along < 8.2
          ? "waxed_weathered_cut_copper"
          : "smooth_quartz",
    },
  );
  porthole(ctx, [0, HUB, Z + 6], "z", "waxed_copper_bulb[lit=true]");
}

function furnish(ctx: BuildContext): void {
  const low = FLOOR + 1;
  mastLadder(ctx, { x: -2, z: Z - 2, top: FLOOR + 5, bottom: low }, POST);
  lantern(ctx, [0, FLOOR + 4, Z + 2], true);
  ctx.set(2, low, Z - 3, "chest[facing=south,type=single]");
  ctx.set(1, low, Z - 3, "barrel[facing=up]");
  ctx.set(2, low, Z, "spruce_stairs[facing=east]");
  ctx.set(2, low, Z + 3, "crafting_table");
  ctx.set(-2, low, Z + 3, "hay_block");
  ctx.set(-2, low + 1, Z + 3, "hay_block");
  ctx.set(-2, low, Z + 2, "hay_block");
  const high = FLOOR + 6;
  ctx.set(2, high, Z - 3, "composter[level=6]");
  ctx.set(2, high, Z + 3, "hay_block");
  ctx.set(-2, high, Z + 3, "barrel[facing=up]");
  lantern(ctx, [-2, high + 1, Z + 3], false);
}

export function postMill(ctx: BuildContext): void {
  trestle(ctx);
  house(ctx);
  works(ctx);
  furnish(ctx);
  field(ctx, { x: -13, z: 4, w: 19, d: 10 }, [WHEAT, WHEAT, CARROT], {
    x: 2,
    z: 4,
    facing: "south",
  });
  ctx.set(-9, -1, 9, "packed_mud");
  scarecrow(ctx, [-9, 0, 9]);
  barn(ctx, { x: 8, z: -12, w: 6, d: 7 }, "calcite");
  cart(ctx, [9, 0, 2]);
  for (const [x, z] of [
    [11, 9],
    [12, 9],
    [11, 10],
  ] as const)
    ctx.set(x, 0, z, "hay_block");
  ctx.set(11, 1, 9, "hay_block[axis=x]");
}
