/** The island mill: a squat white tower behind a wheel of eight cloth sails. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  arms,
  dome,
  door,
  room,
  roundRoom,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BEET,
  DARK,
  field,
  millstones,
  PATINA,
  POST,
  POTATO,
  WHEAT,
} from "./yard.ts";

const Z = -5;
const HUB = 13;

function tower(ctx: BuildContext): void {
  const wall = ctx.mat.noise(
    [
      ["calcite", 5],
      ["smooth_quartz", 2],
      ["diorite", 1],
    ],
    { scale: 2 },
  );
  // A terrace of field stone carries it.
  for (const [x, , z] of cellsIn([-8, 0, -8, 8, 0, 8])) {
    const r = Math.hypot(x, z);
    if (r < 7.6)
      ctx.set(
        x,
        0,
        Z + z,
        r < 6.7 ? "stone_bricks" : "cobblestone_slab[type=bottom]",
      );
  }
  roundRoom(ctx, { x: 0, y: 1, z: Z, h: 12 }, (v) => 5.6 - v * 0.05, {
    wall,
    floor: "stone_bricks",
  });
  for (const [x, , z] of cellsIn([-4, 0, -4, 4, 0, 4]))
    if (ctx.get(x, 6, Z + z) === "minecraft:air")
      ctx.set(x, 6, Z + z, "spruce_planks");
  dome(ctx, [0, 13, Z], { r: 6.4, rise: 6, power: 1 }, PATINA);
  ctx.fill({ x: 0, y: 1, z: Z + 4, w: 1, h: 2, d: 2 }, ctx.AIR);
  ctx.fill({ x: -1, y: 1, z: Z + 5, w: 3, h: 3, d: 1 }, "stone_bricks");
  door(ctx, [0, 1, Z + 5], "front", "spruce_door");
  ctx.set(0, 0, Z + 7, "stone_brick_stairs[facing=north]");
  for (const side of [-1, 1])
    for (const y of [3, 8]) {
      ctx.fill({ x: side * 5, y, z: Z, w: 1, h: 2, d: 1 }, "glass_pane");
      ctx.set(side * 4, y, Z, ctx.AIR);
      ctx.set(side * 4, y + 1, Z, ctx.AIR);
    }
}

function works(ctx: BuildContext): void {
  millstones(ctx, [0, 7, Z], HUB - 1);
  beam(ctx, [0, HUB, Z - 2], [0, HUB, Z + 7], DARK);
  arms(
    ctx,
    [0, HUB, Z + 7],
    { angles: [0, 45, 90, 135, 180, 225, 270, 315], from: 2.4, to: 9.6 },
    {
      spar: DARK,
      width: (along) => along * 0.38,
      cloth: (along) =>
        along > 7.6 && along < 8.6
          ? "waxed_weathered_cut_copper"
          : "smooth_quartz",
    },
  );
  porthole(ctx, [0, HUB, Z + 7], "z", "waxed_copper_bulb[lit=true]");
}

function furnish(ctx: BuildContext): void {
  mastLadder(ctx, { x: 2, z: Z - 2, top: 6, bottom: 1 }, POST);
  lantern(ctx, [0, 5, Z], true);
  ctx.set(-3, 1, Z - 1, "barrel[facing=up]");
  ctx.set(-3, 1, Z, "barrel[facing=up]");
  ctx.set(-3, 1, Z + 1, "hay_block");
  ctx.set(3, 1, Z + 1, "loom[facing=west]");
  ctx.set(-3, 7, Z - 1, "chest[facing=east,type=single]");
  ctx.set(-3, 7, Z + 1, "spruce_stairs[facing=west]");
  ctx.set(3, 7, Z + 1, "composter[level=6]");
  lantern(ctx, [3, 8, Z + 1], false);
}

/** A flat round floor of stone where the grain is trodden out. */
function threshing(ctx: BuildContext, cx: number, cz: number): void {
  for (const [x, , z] of cellsIn([-4, 0, -4, 4, 0, 4])) {
    const r = Math.hypot(x, z);
    if (r < 4.3)
      ctx.set(
        cx + x,
        -1,
        cz + z,
        r > 3.3 ? "cobblestone" : "polished_andesite",
      );
  }
  ctx.fill({ x: cx, y: 0, z: cz, w: 1, h: 2, d: 1 }, "spruce_fence");
  ctx.set(cx + 2, 0, cz, "hay_block[axis=x]");
  ctx.set(cx + 2, 0, cz + 1, "hay_block[axis=z]");
  ctx.set(cx + 2, 1, cz, "hay_block[axis=x]");
}

/** The granary: a low stone box with a flat roof to dry things on. */
function granary(ctx: BuildContext): void {
  room(
    ctx,
    { x: 9, y: 0, z: -13, w: 5, h: 4, d: 7 },
    { wall: "calcite", floor: "packed_mud", post: POST, base: "cobblestone" },
  );
  ctx.fill(
    { x: 8, y: 4, z: -14, w: 7, h: 1, d: 9 },
    "spruce_slab[type=bottom]",
  );
  ctx.fill({ x: 9, y: 4, z: -13, w: 5, h: 1, d: 7 }, "spruce_planks");
  ctx.fill({ x: 11, y: 0, z: -7, w: 1, h: 2, d: 1 }, ctx.AIR);
  ctx.fill({ x: 9, y: 2, z: -11, w: 1, h: 1, d: 3 }, "glass_pane");
  lantern(ctx, [11, 3, -10], true);
  ctx.fill({ x: 10, y: 0, z: -12, w: 3, h: 2, d: 1 }, "hay_block");
  ctx.set(12, 0, -11, "barrel[facing=up]");
  ctx.set(12, 0, -10, "barrel[facing=up]");
  for (const [x, z] of [
    [10, -12],
    [12, -10],
    [12, -9],
  ] as const)
    ctx.set(x, 5, z, "orange_carpet");
}

export function clothMill(ctx: BuildContext): void {
  tower(ctx);
  works(ctx);
  furnish(ctx);
  granary(ctx);
  threshing(ctx, 0, 9);
  field(ctx, { x: -14, z: 4, w: 9, d: 10 }, [WHEAT], {
    x: -6,
    z: 8,
    facing: "east",
  });
  field(ctx, { x: 6, z: 4, w: 9, d: 10 }, [BEET, POTATO], {
    x: 6,
    z: 8,
    facing: "east",
  });
}
