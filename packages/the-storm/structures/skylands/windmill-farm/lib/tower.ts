/** The tall stone mill: three floors under a green cap, and two big fields. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  arms,
  dome,
  door,
  roundRoom,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  barn,
  BEET,
  CARROT,
  cart,
  DARK,
  field,
  millstones,
  PATINA,
  POST,
  POTATO,
  scarecrow,
  WHEAT,
} from "./yard.ts";

const Z = -6;
const HUB = 17;
const FLOORS = [5, 10, 14] as const;
const radius = (level: number): number => 5.5 - level * 0.1;

function tower(ctx: BuildContext): void {
  const stone = ctx.mat.noise(
    [
      ["stone_bricks", 4],
      ["andesite", 2],
      ["cobblestone", 2],
    ],
    { scale: 2 },
  );
  roundRoom(ctx, { x: 0, y: 0, z: Z, h: 19 }, radius, {
    wall: (x, y, z) => {
      if (y < 4) return typeof stone === "function" ? stone(x, y, z) : stone;
      return y === 4 || y === 14 ? "polished_andesite" : "calcite";
    },
    floor: "stone_bricks",
  });
  for (const y of FLOORS)
    for (const [x, , z] of cellsIn([-4, 0, Z - 4, 4, 0, Z + 4]))
      if (ctx.get(x, y, z) === "minecraft:air")
        ctx.set(x, y, z, "spruce_planks");
  // The cap sits on a kerb a little wider than the wall.
  dome(ctx, [0, 19, Z], { r: 5, rise: 5 }, PATINA);
  ctx.set(0, 24, Z, "waxed_lightning_rod[facing=up]");
}

function openings(ctx: BuildContext): void {
  ctx.fill({ x: -1, y: 0, z: Z + 5, w: 3, h: 3, d: 1 }, "stone_bricks");
  door(ctx, [0, 0, Z + 5], "front", "spruce_door");
  ctx.fill({ x: 0, y: 0, z: Z + 4, w: 1, h: 2, d: 1 }, ctx.AIR);
  ctx.set(0, 2, Z + 4, "stone_bricks");
  for (const [y, reach] of [
    [7, 4],
    [12, 4],
  ] as const)
    for (const side of [-1, 1]) {
      const x = side * reach;
      ctx.fill({ x, y, z: Z, w: 1, h: 2, d: 1 }, "glass_pane");
      const sill = {
        ascend: side < 0 ? "right" : "left",
        half: "top",
      } as const;
      ctx.set(x + side, y - 1, Z, ctx.mat.stairs("stone_brick_stairs", sill));
    }
  ctx.fill({ x: 0, y: 2, z: Z - 5, w: 1, h: 1, d: 1 }, "glass_pane");
}

function works(ctx: BuildContext): void {
  millstones(ctx, [0, 6, Z], HUB - 1);
  beam(ctx, [0, HUB, Z - 2], [0, HUB, Z + 6], DARK);
  // The brake wheel inside, and the hub outside.
  porthole(ctx, [0, HUB, Z + 2], "z", `${DARK}[axis=z]`);
  ctx.set(0, HUB - 2, Z + 2, "waxed_cut_copper_slab[type=top]");
  arms(
    ctx,
    [0, HUB, Z + 6],
    { angles: [0, 90, 180, 270], from: 2.5, to: 11 },
    {
      spar: DARK,
      width: () => 3,
      cloth: (along) =>
        along > 8.5 && along < 9.5
          ? "waxed_weathered_cut_copper"
          : "smooth_quartz",
    },
  );
  porthole(ctx, [0, HUB, Z + 6], "z", "waxed_copper_bulb[lit=true]");
}

function furnish(ctx: BuildContext): void {
  mastLadder(ctx, { x: 2, z: Z - 2, top: 5, bottom: 0 }, POST);
  mastLadder(ctx, { x: -2, z: Z - 1, top: 10, bottom: 6 }, POST);
  mastLadder(ctx, { x: 2, z: Z - 1, top: 14, bottom: 11 }, POST);
  // Ground floor: flour sacks and the counter. Milling floor: grain and tools.
  lantern(ctx, [0, 4, Z + 1], true);
  ctx.set(-3, 0, Z - 1, "barrel[facing=up]");
  ctx.set(-3, 0, Z, "barrel[facing=up]");
  ctx.set(-3, 1, Z, "white_carpet");
  ctx.set(-3, 0, Z + 1, "hay_block");
  ctx.set(3, 0, Z + 1, "crafting_table");
  ctx.set(3, 0, Z, "spruce_stairs[facing=east]");
  lantern(ctx, [2, 9, Z + 1], true);
  ctx.set(3, 6, Z + 1, "hay_block");
  ctx.set(-3, 6, Z + 1, "composter[level=6]");
  ctx.set(-2, 6, Z + 2, "grindstone[face=floor,facing=south]");
  // The loft is where the miller sleeps, next to the turning shaft.
  lantern(ctx, [-2, 13, Z + 1], true);
  ctx.set(1, 11, Z + 2, "spruce_slab[type=bottom]");
  ctx.set(2, 11, Z + 2, "chest[facing=north,type=single]");
  ctx.set(-1, 11, Z + 2, "potted_dandelion");
  lantern(ctx, [-2, 15, Z + 1], false);
}

export function towerMill(ctx: BuildContext): void {
  tower(ctx);
  openings(ctx);
  works(ctx);
  furnish(ctx);
  field(ctx, { x: -13, z: 3, w: 11, d: 10 }, [WHEAT], {
    x: -3,
    z: 7,
    facing: "east",
  });
  field(ctx, { x: 3, z: 3, w: 11, d: 10 }, [CARROT, BEET, POTATO], {
    x: 3,
    z: 7,
    facing: "east",
  });
  for (let z = 0; z <= 13; z += 1)
    for (let x = -1; x <= 1; x += 1)
      if (x === 0 || ctx.noise(x * 5, z * 3, { scale: 2 }) < 0.6)
        ctx.set(x, -1, z, "packed_mud");
  ctx.set(-8, -1, 8, "packed_mud");
  scarecrow(ctx, [-8, 0, 8]);
  barn(ctx, { x: 7, z: -13, w: 7, d: 8 }, "spruce_planks");
  cart(ctx, [-9, 0, -4]);
}
