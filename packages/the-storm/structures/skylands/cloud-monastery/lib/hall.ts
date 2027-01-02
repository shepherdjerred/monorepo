/** The prayer hall with its wind organ, and the scriptorium beneath it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { door } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { flight, newel } from "./ground.ts";
import {
  BEAM,
  BLUE,
  floor,
  lancet,
  plaster,
  steepRoof,
  stow,
  walls,
  type Plan,
  type Spot,
} from "./look.ts";

export type Hall = {
  plan: Plan;
  /** Middle of the door in the right wall. */
  doorZ: number;
  /** First step of the stair down, along the left wall towards the front. */
  stairZ: number;
  /** Back wall of the scriptorium. */
  libraryZ: number;
  /** First step of the stair down to the founder's cell, along the right wall. */
  founderZ: number;
};

const WALL = 11;
export const LIBRARY = -7;

/** Flat piers between the windows, all the way down the front. */
function piers(ctx: BuildContext, h: Hall, low: number): void {
  const { x0, z0, x1, z1 } = h.plan;
  const white = plaster(ctx);
  const pier = (x: number, z: number, from: number): void => {
    for (let y = from; y < WALL; y += 1) stow(ctx, [x, y, z], white);
  };
  for (let z = z0; z <= z1; z += 4) {
    const foot = z > 0 ? low : 0;
    // Over the door the pier stops short of its lintel.
    const overDoor = Math.abs(z - h.doorZ - 0.5) <= 2;
    pier(x0 - 1, z, foot);
    pier(x1 + 1, z, overDoor ? 4 : foot);
  }
  for (let x = x0; x <= x1; x += 4) pier(x, z1 + 1, low);
}

export function hall(ctx: BuildContext, h: Hall): void {
  const { plan } = h;
  const { x0, z0, x1, z1 } = plan;
  const middle = (x0 + x1) / 2;
  walls(ctx, plan, [0, WALL]);
  steepRoof(ctx, plan, WALL + 1, 12);
  floor(ctx, plan, -1, (x, _y, z) =>
    Math.abs(x - middle) <= 1
      ? "polished_deepslate"
      : (x + z) % 2 === 0
        ? "polished_diorite"
        : "polished_andesite",
  );
  piers(ctx, h, LIBRARY);
  for (let z = z0 + 2; z < z1; z += 4)
    for (const [x, out] of [
      [x0, "left"],
      [x1, "right"],
    ] as const)
      if (out === "left" || Math.abs(z - h.doorZ) > 2)
        lancet(ctx, [x, 3, z], 6, out);
  for (const [x, y, high] of [
    [middle - 4, 2, 8],
    [middle, 2, 14],
    [middle + 4, 2, 8],
  ] as const)
    lancet(ctx, [x, y, z1], high, "front");
  for (let z = z0 + 4; z < z1 - 1; z += 4) truss(ctx, plan, z);
  organ(ctx, plan);
  congregation(ctx, h);
  for (const z of [h.doorZ, h.doorZ + 1])
    for (let y = 0; y < 3; y += 1) ctx.set(x1, y, z, ctx.AIR);
  for (const [z, y] of [
    [h.doorZ - 1, 0],
    [h.doorZ - 1, 1],
    [h.doorZ - 1, 2],
    [h.doorZ + 2, 0],
    [h.doorZ + 2, 1],
    [h.doorZ + 2, 2],
    [h.doorZ - 1, 3],
    [h.doorZ, 3],
    [h.doorZ + 1, 3],
    [h.doorZ + 2, 3],
  ] as const)
    ctx.set(x1, y, z, BLUE);
}

/** A tie beam on wall posts, with two lights hung low from it. */
function truss(ctx: BuildContext, { x0, x1 }: Plan, z: number): void {
  const middle = (x0 + x1) / 2;
  beam(ctx, [x0 + 1, WALL, z], [x1 - 1, WALL, z], BEAM);
  beam(ctx, [middle, WALL + 1, z], [middle, WALL + 7, z], BEAM);
  for (const x of [x0 + 1, x1 - 1])
    for (let y = WALL - 1; y > 6; y -= 1)
      stow(ctx, [x, y, z], `${BEAM}[axis=y]`);
  for (const x of [middle - 3, middle + 3]) {
    for (let y = WALL - 1; y > 6; y -= 1)
      ctx.set(x, y, z, "iron_chain[axis=y]");
    lantern(ctx, [x, 6, z], true);
  }
}

/** The wind organ: pipes of copper up the whole back wall. */
function organ(ctx: BuildContext, { x0, x1, z0 }: Plan): void {
  const middle = (x0 + x1) / 2;
  const z = z0 + 2;
  ctx.fill(
    { x: x0 + 2, y: 0, z: z - 1, w: x1 - x0 - 3, h: 2, d: 2 },
    "dark_oak_planks",
  );
  for (let x = x0 + 2; x <= x1 - 2; x += 1)
    pipe(ctx, x, z, Math.abs(x - middle));
  // The keys, and the player's stool.
  for (const x of [middle - 1, middle, middle + 1])
    ctx.set(
      x,
      0,
      z + 1,
      ctx.mat.stairs("dark_oak_stairs", { ascend: "back", half: "top" }),
    );
  ctx.set(middle, 0, z + 3, "spruce_slab[type=bottom]");
  for (const x of [middle - 2, middle + 2]) {
    ctx.set(x, 0, z + 1, "dark_oak_planks");
    ctx.set(x, 1, z + 1, "candle[candles=3,lit=true]");
  }
}

/** One pipe: the great ones stand in front, the small in the gaps behind. */
function pipe(ctx: BuildContext, x: number, z: number, off: number): void {
  const great = off % 2 === 0;
  const high = Math.floor(great ? 13 - off * 1.5 : 10 - off);
  const pz = great ? z : z - 1;
  const copper = great ? "waxed_cut_copper" : "waxed_exposed_cut_copper";
  ctx.fill({ x, y: 2, z: pz, w: 1, h: high - 1, d: 1 }, copper);
  ctx.set(x, 3, pz, "waxed_chiseled_copper");
  ctx.set(x, high + 1, pz, "waxed_lightning_rod[facing=up]");
}

/** Cushions in rows, one of them left out of line. */
function congregation(ctx: BuildContext, h: Hall): void {
  const { x0, x1, z0, z1 } = h.plan;
  const middle = (x0 + x1) / 2;
  for (let z = z0 + 7; z <= z1 - 4; z += 2)
    for (const off of [-3, -2, 2, 3, 4])
      if (off !== 4 || Math.abs(z - h.doorZ) > 2)
        ctx.set(
          middle + off,
          0,
          z,
          off % 2 === 0 ? "blue_carpet" : "light_gray_carpet",
        );
  ctx.set(middle + 1, 0, z1 - 2, "blue_carpet");
  ctx.set(middle + 1, 0, z1 - 1, "potted_blue_orchid");
  ctx.set(middle - 1, 0, z1 - 1, "potted_blue_orchid");
  descent(ctx, h);
}

/** The stair down to the scriptorium, behind a rail. */
function descent(ctx: BuildContext, h: Hall): void {
  const { x0 } = h.plan;
  flight(
    ctx,
    { from: [x0 + 1, 0, h.stairZ], down: "front", steps: 7, wide: 2 },
    "polished_deepslate_stairs",
  );
  for (let z = h.stairZ; z <= h.stairZ + 5; z += 1)
    if (z < h.plan.z1) ctx.set(x0 + 3, 0, z, "spruce_fence");
  for (const x of [x0 + 1, x0 + 2]) ctx.set(x, 0, h.stairZ + 5, "spruce_fence");
  newel(ctx, [x0 + 3, 0, h.stairZ]);
}

/** Shelves, writing desks at the windows, and the globe of the sky. */
export function scriptorium(ctx: BuildContext, h: Hall): void {
  const plan: Plan = { ...h.plan, z0: h.libraryZ };
  const { x0, x1, z0, z1 } = plan;
  const y = LIBRARY;
  const middle = (x0 + x1) / 2;
  walls(ctx, plan, [y, -2], false);
  floor(ctx, plan, y - 1, (x, _y, z) =>
    (x - z) % 3 === 0 ? "dark_oak_planks" : "spruce_planks",
  );
  for (let z = z0 + 2; z < z1; z += 4)
    beam(ctx, [x0 + 1, -2, z], [x1 - 1, -2, z], "dark_oak_log");
  // Shelves on every wall the rock is behind, but none where a stair lands.
  for (let z = z0 + 1; z < Math.min(-1, z1 - 3); z += 1) {
    const post = (z - z0) % 4 === 2;
    if (z < h.stairZ - 1) shelf(ctx, x0 + 1, z, post);
    if (z < h.founderZ - 9) shelf(ctx, x1 - 1, z, post);
  }
  for (let x = x0 + 3; x <= x1 - 3; x += 1)
    shelf(ctx, x, z0 + 1, (x - x0) % 4 === 0);
  for (const x of [middle - 4, middle, middle + 4]) {
    lancet(ctx, [x, y + 1, z1], 3, "front");
    ctx.set(x, y, z1 - 1, "lectern[facing=north,has_book=false]");
    ctx.set(x, y, z1 - 2, "spruce_stairs[facing=north]");
  }
  globe(ctx, [middle, y, Math.round((z0 + z1) / 2) - 1]);
  const last = z0 + 2 + 4 * Math.floor((z1 - z0 - 3) / 4);
  for (const [x, z] of [
    [middle + 2, last],
    [middle - 1, z0 + 2],
  ] as const)
    lantern(ctx, [x, -3, z], true);
}

function shelf(ctx: BuildContext, x: number, z: number, post: boolean): void {
  for (let y = LIBRARY; y < LIBRARY + 4; y += 1)
    stow(ctx, [x, y, z], post ? "dark_oak_log[axis=y]" : "bookshelf");
}

/** A globe of the sky on a copper stand, chalked stars on blue. */
function globe(
  ctx: BuildContext,
  [cx, y, cz]: readonly [number, number, number],
): void {
  for (const [dx, v, dz] of cellsIn([-2, 0, -2, 2, 4, 2])) {
    const r = Math.hypot(dx, v - 2.5, dz);
    if (r < 1.9 && v > 0)
      ctx.set(
        cx + dx,
        y + v,
        cz + dz,
        (dx * 3 + v * 2 + dz * 5) % 7 === 0 ? "calcite" : "blue_concrete",
      );
  }
  ctx.set(cx, y, cz, "waxed_cut_copper");
  ctx.set(cx - 3, y, cz - 3, "dark_oak_fence");
  ctx.set(cx - 3, y + 1, cz - 3, "candle[candles=2,lit=true]");
}

/** Stair and passage down to the founder's cell, and the round cell itself. */
export function founder(
  ctx: BuildContext,
  at: { x: number; stairZ: number; cellX: number; cellZ: number },
): void {
  const y = LIBRARY;
  const low = y - 7;
  flight(
    ctx,
    { from: [at.x, y, at.stairZ], down: "back", steps: 7, wide: 2 },
    "polished_deepslate_stairs",
  );
  const end = at.stairZ - 7;
  for (let z = end + 2; z <= at.stairZ; z += 1)
    stow(ctx, [at.x - 1, y, z], "spruce_fence");
  for (const x of [at.x, at.x + 1]) stow(ctx, [x, y, end + 2], "spruce_fence");
  newel(ctx, [at.x - 1, y, at.stairZ]);
  passage(ctx, { x0: at.x, x1: at.x + 1, z0: end - 3, z1: end }, low);
  passage(
    ctx,
    { x0: Math.min(at.x, at.cellX), x1: at.x + 1, z0: end - 3, z1: end - 3 },
    low,
  );
  for (const x of [at.x, at.x + 1]) {
    door(ctx, [x, low, end - 2], "front", "spruce_door");
    ctx.set(x, low + 2, end - 2, BLUE);
  }
  cell(ctx, [at.cellX, low, at.cellZ]);
}

function passage(ctx: BuildContext, plan: Plan, y: number): void {
  floor(ctx, plan, y - 1, "polished_deepslate");
  for (const v of [0, 1, 2]) floor(ctx, plan, y + v, ctx.AIR);
}

/** A round room cut from the rock, with a ring let into its floor. */
function cell(ctx: BuildContext, [cellX, low, cellZ]: Spot): void {
  for (const [dx, v, dz] of cellsIn([-4, -1, -4, 4, 4, 4])) {
    const r = Math.hypot(dx, dz);
    const roof = v > 2 ? 4.4 - (v - 2) * 1.2 : 4.4;
    if (r > roof) continue;
    const ring = r > 2.6 && r < 3.6;
    const stone = ring ? "calcite" : "polished_deepslate";
    ctx.set(cellX + dx, low + v, cellZ + dz, v < 0 ? stone : ctx.AIR);
  }
  ctx.set(
    cellX,
    low,
    cellZ - 3,
    "vault[facing=south,ominous=false,vault_state=inactive]",
  );
  for (const dx of [-1, 1])
    ctx.set(cellX + dx, low, cellZ - 3, "candle[candles=4,lit=true]");
  // A mat, a bowl of water, and one blue flower: all that was owned here.
  ctx.set(cellX, low, cellZ, "blue_carpet");
  ctx.set(cellX - 3, low, cellZ + 1, "water_cauldron[level=3]");
  ctx.set(cellX - 3, low, cellZ - 1, "potted_blue_orchid");
  ctx.set(cellX - 3, low, cellZ + 2, "candle[candles=1,lit=true]");
  lantern(ctx, [cellX, low + 4, cellZ], true);
}
