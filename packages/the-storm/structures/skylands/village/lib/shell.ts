/** Raises a plan: foundation, floors, walls, frame, roof, windows and door. */
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { BEHIND, keyOf, OUT, stack } from "./frame.ts";
import type { Column } from "./ground.ts";
import { bays, type House, type Run, type Volume, WALL } from "./house.ts";

const DEEP = -3;

export function shell(house: House): void {
  foundation(house);
  walls(house);
  frame(house);
  roof(house);
  porches(house);
  rooms(house);
  sealDomes(house);
}

function foundation(house: House): void {
  const { ctx, palette, floor, style } = house;
  for (const [x, z] of house.cells((a, b) => house.has(a, b))) {
    const rim = house.isRim(x, z);
    const stilt = rim && (x + z) % 2 === 0;
    for (let y = DEEP; y < floor; y += 1) {
      if (style.stilts !== true || y < 0) ctx.set(x, y, z, palette.base);
      else if (stilt) ctx.set(x, y, z, ctx.mat.axis(palette.post, "y"));
    }
    if (rim && style.relief === 1) continue;
    const day = house.roomOf(x, z) === 0;
    ctx.set(x, floor - 1, z, palette.floors[day ? 0 : 1]);
  }
}

function walls(house: House): void {
  const { ctx, palette, floor, style } = house;
  const solid = (x: number, z: number): boolean =>
    house.isWall(x, z) || (style.thick === true && house.isRim(x, z));
  for (const [x, z] of house.cells(solid)) {
    const top = house.ceiling(x, z) + 0.5;
    for (let y = floor; y < top; y += 1)
      ctx.set(x, y, z, y > floor + WALL ? palette.gable : palette.wall);
  }
  for (const [x, z] of house.cells((a, b) => house.has(a, b)))
    header(house, x, z);
}

/** Closes the step where a high roof meets a lower one. */
function header(house: House, x: number, z: number): void {
  const own = house.ceiling(x, z);
  const lower = Object.values(OUT)
    .filter(([dx, dz]) => house.has(x + dx, z + dz))
    .map(([dx, dz]) => house.ceiling(x + dx, z + dz));
  const low = Math.min(own, ...lower);
  if (own - low < 1.6) return;
  const kit = house.roofAt(x + 0.5, z + 0.5)?.roof.kit;
  for (let y = Math.floor(low); y < own + 0.5; y += 1)
    house.ctx.set(x, y, z, kit?.full ?? house.palette.gable);
}

/** A post up to the roof, or up to `limit`. */
function post(house: House, [x, z]: Column, limit = 99): void {
  const { ctx, palette, floor } = house;
  const top = Math.min(limit, house.ceiling(x, z) + 0.5);
  stack(ctx, [x, z], [floor, top], ctx.mat.axis(palette.post, "y"));
}

/** The beam under the eaves, or a thick wall where the roof comes too low. */
function plate(house: House, x: number, z: number): void {
  const { ctx, palette, floor, style } = house;
  const top = house.ceiling(x, z) + 0.5;
  if (top > floor + WALL) {
    const acrossX = house.isRim(x - 1, z) || house.isRim(x + 1, z);
    const beam = ctx.mat.axis(palette.beam, acrossX ? "x" : "z");
    ctx.set(x, floor + WALL, z, beam);
  } else if (style.relief === 1) stack(ctx, [x, z], [floor, top], palette.base);
}

/** Posts at the corners and between the bays, and a beam under the eaves. */
function frame(house: House): void {
  if (house.style.thick === true) return;
  for (const [x, z] of house.cells((a, b) => house.isRim(a, b)))
    plate(house, x, z);
  const out = house.style.relief;
  for (const run of house.runs()) {
    // The short steps of an octagon have no posts of their own.
    if (run.length < 3) continue;
    const at = (u: number): Column => {
      const [x, , z] = run.sheet.at(u, 0, out);
      return [x, z];
    };
    for (const u of [-out, ...postsOf(house, run), run.length - 1 + out])
      post(house, at(u));
    const gap = doorIn(house, run);
    // On a narrow front the corner posts already frame the door.
    if (gap === null || run.length < 7) continue;
    for (const u of [gap - 1, gap + 1]) post(house, at(u), house.floor + WALL);
  }
}

/** Where the door stands along a run, if it is in this one. */
function doorIn(house: House, run: Run): number | null {
  if (run.sheet.dir !== "front") return null;
  const u = house.door.x - run.sheet.origin[0];
  const here = run.sheet.origin[2] === house.door.z;
  return here && u >= 0 && u < run.length ? u : null;
}

/** The parts of a run left and right of its door. */
function stretches(
  house: House,
  run: Run,
): readonly [from: number, n: number][] {
  const gap = doorIn(house, run);
  if (gap === null) return [[0, run.length]];
  return [
    [0, gap - 1],
    [gap + 2, run.length - gap - 2],
  ];
}

function postsOf(house: House, run: Run): number[] {
  return stretches(house, run).flatMap(([from, n]) =>
    bays(n).posts.map((u) => from + u),
  );
}

/** Places in a run where a window may go. */
function glazed(house: House, run: Run): number[] {
  if (house.style.relief === 0 && run.length < 3) return [];
  return stretches(house, run)
    .filter(([, n]) => n > 0)
    .flatMap(([from, n]) => bays(n).windows.map((u) => from + u))
    .filter((u) => {
      const [x, , z] = run.sheet.at(u, 0, 0);
      const ends = run.length > 3 && (u === 0 || u === run.length - 1);
      return !ends && !house.solid.has(keyOf(x, z));
    });
}

/** Draws the windows last, so that they miss whatever stands on the walls. */
export function windows(house: House): void {
  for (const run of house.runs())
    for (const u of glazed(house, run))
      house.style.window(house, { sheet: run.sheet, u });
}

function roof(house: House): void {
  const { palette } = house;
  const kit = (x: number, _y: number, z: number): Kit => {
    const found = house.roofAt(x + 0.5, z + 0.5)?.roof;
    if (found?.trim(x + 0.5, z + 0.5) === true) return palette.trim;
    return found?.kit ?? palette.roof;
  };
  fitSolid(house.ctx, {
    bounds: [-10, 0, -10, 10, Math.ceil(house.top), 10],
    inside: (x, y, z) => {
      const found = house.roofAt(x, z);
      if (found === null) return false;
      return y < found.top && y > found.top - found.roof.thick;
    },
    kit,
  });
}

/** A roof on posts for every open volume, up against the walls. */
function porches(house: House): void {
  for (const volume of house.volumes)
    if (volume.open === true) porch(house, volume);
}

function porch(house: House, { roof: cover, plot }: Volume): void {
  const { ctx, palette } = house;
  fitSolid(ctx, {
    bounds: [-10, 0, -10, 10, 20, 10],
    inside: (x, y, z) => {
      const top = cover.height(x, z);
      return y < top && y > top - cover.thick;
    },
    keep: (x, y, z) => house.isEmpty(x, y, z) && !house.isRoom(x, z),
    kit: (x, _y, z) =>
      cover.trim(x + 0.5, z + 0.5) ? palette.trim : palette.roof,
  });
  const [x0, z0, x1, z1] = plot;
  const corners = [
    [x0, z0],
    [x0, z1],
    [x1, z0],
    [x1, z1],
  ] as const;
  for (const [x, z] of corners) {
    if (house.has(x, z)) continue;
    ctx.set(x, -1, z, palette.base);
    const top = cover.height(x + 0.5, z + 0.5) - cover.thick + 0.5;
    stack(ctx, [x, z], [0, top], ctx.mat.axis(palette.post, "y"));
  }
}

/** Clears the rooms, and ties the roof together over them. */
function rooms(house: House): void {
  const { ctx, floor } = house;
  for (const [x, z] of house.cells((a, b) => house.has(a, b)))
    for (let y = floor; y < house.ceiling(x, z); y += 1)
      if (house.isEmpty(x, y, z)) ctx.set(x, y, z, ctx.AIR);
}

/** Makes a dome's shell whole where a stair alone parts the room from the sky. */
function sealDomes(house: House): void {
  const { ctx } = house;
  for (const [x, z] of house.cells((a, b) => house.has(a, b))) {
    const kit = house.roofAt(x + 0.5, z + 0.5)?.roof.kit;
    if (kit === undefined) continue;
    for (let y = house.floor + WALL; y < house.top + 1; y += 1) {
      if (!/stairs|slab/u.test(ctx.get(x, y, z))) continue;
      const around = new Set([
        ctx.get(x, y + 1, z),
        ctx.get(x, y - 1, z),
        ...Object.values(OUT).map(([dx, dz]) => ctx.get(x + dx, y, z + dz)),
      ]);
      if (around.has(ctx.AIR) && around.has(ctx.KEEP))
        ctx.set(x, y, z, kit.full);
    }
  }
}

/** How far a deck on posts reaches out from the door of a house on stilts. */
const DECK = 2;

/** A landing before the door, so that nobody opens it over the steps. */
function landing(house: House): void {
  const { ctx, palette, floor } = house;
  const { x, z } = house.door;
  const at = { x: x - 1, y: floor - 1, z: z + 1 };
  ctx.fill({ ...at, w: 3, h: 1, d: DECK }, palette.planks);
  for (const side of [-1, 1])
    for (let y = 0; y < floor - 1; y += 1)
      ctx.set(x + side, y, z + DECK, palette.fence);
}

/** A wooden door a villager can open, and steps down to the ground. */
export function door(house: House): void {
  const { ctx, palette, floor, style } = house;
  const { x, z } = house.door;
  for (const [y, half] of [
    [0, "lower"],
    [1, "upper"],
  ] as const)
    ctx.set(
      x,
      floor + y,
      z,
      ctx.mat.block(palette.door, { facing: "north", half }),
    );
  for (const [cx, cy, cz] of cellsIn([x, floor, z + 1, x, floor + 2, z + 1]))
    if (style.relief === 1) ctx.set(cx, cy, cz, ctx.AIR);
  const [deck, side] = style.stilts === true ? [DECK, 1] : [0, 0];
  if (deck > 0) landing(house);
  for (let i = 1; i <= floor; i += 1) {
    const step = ctx.mat.stairs(palette.stairs, { ascend: BEHIND.front });
    const at = { x: x - side, z: z + deck + i, w: 1 + 2 * side, d: 1 };
    ctx.fill({ ...at, y: floor - i, h: 1 }, step);
    for (let y = floor - i - 1; y >= -1; y -= 1)
      ctx.fill({ ...at, y, h: 1 }, palette.base);
  }
  const run = house.runs().find((r) => doorIn(house, r) !== null);
  if (run === undefined) throw new Error("The door is in no wall");
  style.doorway(house, { sheet: run.sheet, u: doorIn(house, run) ?? 0 });
}
