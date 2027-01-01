/** Furniture: beds, hearths, tables and the lamps over them. */
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { BEHIND, type Cell } from "./frame.ts";
import { type House, WALL } from "./house.ts";
import type { Piece, Rooms, Spot } from "./rooms.ts";

/** Blocks that turn their front into the room. */
const TURNS =
  /furnace|smoker|loom|stonecutter|lectern|chest|_shelf|bookshelf$|bee|anvil|decorated_pot|barrel|grindstone|ladder|wall_banner/u;
const PLAIN = /^bookshelf$/u;

/** A block that faces `dir` if it has a front. */
export function facing(house: House, id: string, dir: Dir): string {
  const { mat } = house.ctx;
  if (!TURNS.test(id) || PLAIN.test(id)) return mat.block(id);
  if (id === "barrel") return mat.block(id, { facing: "up" });
  const face = id === "grindstone" ? { face: "floor" } : {};
  return mat.block(id, { ...face, facing: mat.facing(dir) });
}

export function lantern(house: House, cell: Cell, hanging: boolean): void {
  house.put(
    cell,
    house.ctx.mat.block("waxed_copper_lantern", {
      hanging: hanging.toString(),
    }),
  );
}

function bed(spot: Spot, u: number): void {
  const { house, cell, dir } = spot;
  const { mat } = house.ctx;
  const id = `${house.palette.bed}_bed`;
  const towards = mat.facing(BEHIND[dir]);
  house.put(cell(u, 0, 0), mat.block(id, { part: "head", facing: towards }));
  house.put(cell(u, 0, 1), mat.block(id, { part: "foot", facing: towards }));
}

/** Two beds with a night stand between them. */
export const twoBeds: Piece = {
  name: "two beds",
  size: [3, 2],
  where: "corner",
  draw: (spot) => {
    bed(spot, 0);
    bed(spot, 2);
    const { house, cell } = spot;
    house.put(cell(1, 0, 0), house.palette.planks);
    house.put(cell(1, 1, 0), house.palette.pot);
    house.put(
      cell(1, 0, 1),
      house.ctx.mat.block(`${house.palette.rug[0]}_carpet`),
    );
  },
};

export const oneBed: Piece = {
  name: "a bed",
  size: [2, 2],
  where: "corner",
  draw: (spot) => {
    bed(spot, 0);
    const { house, cell } = spot;
    house.put(cell(1, 0, 0), house.palette.planks);
    house.put(
      cell(1, 1, 0),
      house.ctx.mat.block("candle", { candles: "2", lit: "true" }),
    );
    house.put(
      cell(1, 0, 1),
      house.ctx.mat.block(`${house.palette.rug[0]}_carpet`),
    );
  },
};

/** A fire in the wall, with its chimney carried up past the roof. */
export const hearth: Piece = {
  name: "a hearth",
  size: [3, 1],
  tall: true,
  where: "middle",
  draw: (spot) => {
    const { house, cell, along } = spot;
    const { stone, stoneStairs } = house.palette;
    const { mat } = house.ctx;
    for (const u of [0, 2]) {
      house.put(cell(u, 0, 0), stone);
      house.put(cell(u, 1, 0), stone);
      house.put(
        cell(u, 2, 0),
        mat.stairs(stoneStairs, { ascend: u === 0 ? along : BEHIND[along] }),
      );
    }
    house.put(cell(1, 0, 0), mat.block("campfire", { lit: "true" }));
    house.put(cell(1, 2, 0), stone);
    house.put(cell(1, 1, 0), house.ctx.AIR);
    for (let v = 3; v <= WALL; v += 1) house.put(cell(1, v, 0), stone);
    chimney(house, cell(1, 0, -1), cell(1, 0, -2));
  },
};

/** Two columns of stone behind a fire; the outer one rises over the roof. */
function chimney(house: House, inner: Cell, outer: Cell): void {
  const { ctx, palette } = house;
  const roofs = [inner, outer].map(([x, , z]) => house.ceiling(x, z) + 3);
  const near = Math.max(...roofs.filter((y) => Number.isFinite(y)));
  // High enough to draw, by the roofs close by and not by a far tower.
  const close = house
    .cells((x, z) => Math.hypot(x - outer[0], z - outer[2]) < 6)
    .map(([x, z]) => house.ceiling(x, z));
  const top = Math.ceil(Math.max(near + 1, ...close));
  for (const [x, , z] of [inner, outer])
    for (
      let y = -3;
      y <= (x === inner[0] && z === inner[2] ? near : top);
      y += 1
    )
      ctx.set(x, y, z, palette.flue ?? palette.stone);
  const [x, , z] = outer;
  ctx.set(x, top + 1, z, palette.stoneWall);
}

/** A stove of copper and stone, for houses that will not bear a fire. */
export const stove: Piece = {
  name: "a stove",
  size: [2, 1],
  tall: true,
  where: "middle",
  draw: (spot) => {
    const { house, cell, dir } = spot;
    const { mat } = house.ctx;
    house.put(
      cell(0, 0, 0),
      mat.block("furnace", { facing: mat.facing(dir), lit: "true" }),
    );
    house.put(cell(1, 0, 0), house.palette.stone);
    house.put(cell(0, 1, 0), house.palette.stoneWall);
    house.put(cell(0, 2, 0), house.palette.stoneWall);
    house.put(cell(1, 1, 0), house.palette.pot);
  },
};

/** An open fire on a raised stone bed, in the middle of the floor. */
export function firePit(rooms: Rooms, near: readonly [number, number]): void {
  const at = rooms.island(near, [1, 3]);
  if (at === null) throw new Error("No room for a fire pit");
  const { house } = rooms;
  const [x, y, z] = at;
  const { mat } = house.ctx;
  for (let i = 0; i < 3; i += 1)
    house.ctx.set(x, y, z + i, house.palette.stone);
  house.ctx.set(x, y + 1, z + 1, mat.block("campfire", { lit: "true" }));
}

/** A table with a seat at each end, and something left on it. */
export function table(
  rooms: Rooms,
  near: readonly [number, number],
  left: string,
): boolean {
  const at = rooms.island(near, [4, 1]);
  if (at === null) return false;
  const { house } = rooms;
  const { mat } = house.ctx;
  const { stairs } = house.palette;
  const [x, y, z] = at;
  house.ctx.set(x, y, z, mat.stairs(stairs, { ascend: "left" }));
  house.ctx.set(x + 3, y, z, mat.stairs(stairs, { ascend: "right" }));
  for (const [dx, ascend] of [
    [1, "left"],
    [2, "right"],
  ] as const)
    house.ctx.set(x + dx, y, z, mat.stairs(stairs, { ascend, half: "top" }));
  house.ctx.set(x + 1, y + 1, z, mat.block(left));
  house.ctx.set(
    x + 2,
    y + 1,
    z,
    mat.block("candle", { candles: "3", lit: "true" }),
  );
  return true;
}

/** A beam across the room at eaves height, with a lamp under its middle. */
export function tieBeam(house: House, axis: "x" | "z", at: number): void {
  const { ctx, palette, floor } = house;
  const y = floor + WALL;
  const beam = ctx.mat.axis(palette.beam, axis);
  const cells = house
    .cells((x, z) => (axis === "x" ? z : x) === at && house.isRoom(x, z))
    .filter(([x, z]) => house.ceiling(x, z) > y && house.isEmpty(x, y, z));
  for (const [x, z] of cells) ctx.set(x, y, z, beam);
  const middle = cells[Math.floor(cells.length / 2)];
  if (middle === undefined) return;
  const [x, z] = middle;
  if (house.isEmpty(x, y - 1, z)) lantern(house, [x, y - 1, z], true);
}

/** A table as long as the hall allows, with a bench down both sides. */
export function longTable(rooms: Rooms, length: number): void {
  const { house } = rooms;
  const at = rooms.island(
    [house.heart[0] - (length - 1) / 2, house.heart[1] - 1],
    [length, 3],
  );
  if (at === null) throw new Error("No room for the long table");
  const { mat } = house.ctx;
  const { stairs, planks, slab } = house.palette;
  const [x, y, z] = at;
  for (let i = 0; i < length; i += 1) {
    house.ctx.set(x + i, y, z, mat.stairs(stairs, { ascend: "back" }));
    house.ctx.set(x + i, y, z + 2, mat.stairs(stairs, { ascend: "front" }));
    const end = i === 0 || i === length - 1;
    house.ctx.set(
      x + i,
      y,
      z + 1,
      end ? planks : mat.block(slab, { type: "top" }),
    );
  }
  const laid = ["candle[candles=4,lit=true]", "cake", "", "flower_pot", ""];
  for (let i = 0; i < length; i += 1) {
    const thing = laid[i % laid.length] ?? "";
    if (thing !== "") house.ctx.set(x + i, y + 1, z + 1, thing);
  }
}
