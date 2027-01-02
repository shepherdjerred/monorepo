/** Small outdoor things several styles use. */
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import type { House, Opening } from "./house.ts";
import type { Column } from "./ground.ts";
import { Sheet } from "./frame.ts";

/** Glass in the middle column of a bay. */
export function pane(house: House, { sheet, u }: Opening, rows = 2): void {
  for (let v = 1; v <= rows; v += 1)
    house.put(sheet.at(u, v, 0), house.palette.glass);
}

/** Open shutters on both sides of a window. */
export function shutters(
  house: House,
  { sheet, u }: Opening,
  out: number,
): void {
  const { mat } = house.ctx;
  for (const side of [-1, 1])
    for (const v of [1, 2]) {
      const cell = sheet.at(u + side, v, out);
      if (!house.isEmpty(...cell)) continue;
      const [x, y, z] = sheet.at(u + side, v, out - 1);
      if (house.isEmpty(x, y, z)) continue;
      const props = { facing: mat.facing(sheet.dir), open: "true" };
      house.put(cell, mat.block(house.palette.trapdoor, props));
    }
}

/** A trough of flowers under a window, held by a trapdoor in front. */
export function flowerBox(
  house: House,
  { sheet, u }: Opening,
  plants: readonly string[],
): void {
  plants.forEach((plant, i) => {
    const at = u + i - Math.floor(plants.length / 2);
    const cell = sheet.at(at, 0, 1);
    if (!house.isEmpty(...cell)) return;
    house.put(cell, house.palette.planks);
    const top = sheet.at(at, 1, 1);
    if (house.isEmpty(...top)) house.put(top, house.ctx.mat.block(plant));
  });
}

/** A finial of copper standing on the highest block of a column. */
export function topOf(house: House, x: number, z: number): number {
  for (let y = 30; y > 0; y -= 1) if (!house.isEmpty(x, y, z)) return y;
  return 0;
}

const COPPER = "waxed_cut_copper";

/** The copper around the porthole's glass: blocks beside it, stairs at corners. */
function copperAt(house: House, u: number, v: number): Material {
  if (u === 0 || v === 0) return COPPER;
  return house.ctx.mat.stairs(`${COPPER}_stairs`, {
    ascend: u < 0 ? "right" : "left",
    half: v < 0 ? "top" : "bottom",
  });
}

/**
 * The mark every Skylands place carries once: a round copper window, three
 * across, over the hall's door.
 */
export function porthole(house: House, y: number): void {
  const { ctx, style } = house;
  const wall = new Sheet([house.door.x, y, house.door.z], "front");
  const plane = style.thick === true ? 1 : 0;
  for (const u of [-1, 0, 1])
    for (const v of [-1, 0, 1]) {
      house.put(wall.at(u, v, plane), copperAt(house, u, v));
      if (plane === 0 && style.relief === 1)
        house.put(wall.at(u, v, 1), ctx.AIR);
    }
  house.put(wall.at(0, 0, plane), "yellow_stained_glass");
  if (plane === 1) house.put(wall.at(0, 0, 0), ctx.AIR);
}

/** One banner on the wall behind a cell of the hall, where there is room. */
function banner(house: House, [x, z]: Column, colour: string): void {
  let back = z;
  while (house.isRoom(x, back)) back -= 1;
  const y = house.floor + 5;
  const cell = [x, y, back + 1] as const;
  const free = house.isEmpty(...cell) && house.ceiling(x, back + 1) > y + 1;
  const wall = house.ctx.get(x, y, back);
  const firm = house.isWall(x, back) && !/glass|air|keep/u.test(wall);
  if (free && firm) house.put(cell, `${colour}_wall_banner[facing=south]`);
}

/** Banners in pairs, high on the back wall of a hall. */
export function banners(house: House, colours: readonly string[]): void {
  const [outer = "white", inner = "white"] = colours;
  const [cx, cz] = house.heart;
  for (const dx of [-5, -3, 3, 5])
    banner(
      house,
      [Math.round(cx) + dx, Math.round(cz)],
      Math.abs(dx) === 5 ? outer : inner,
    );
}
