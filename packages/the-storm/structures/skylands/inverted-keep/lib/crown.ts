import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  FACES,
  INWARD,
  kit,
  onFace,
  sideOf,
  square,
  type Kit,
  type Part,
} from "./kit.ts";
import { shaftLining, spiral, stairRail } from "./stair.ts";

/** Lengths of the four hanging roofs, so the outline is not symmetric. */
const TOWERS = [
  { x: 17, z: 17, roof: 19 },
  { x: -17, z: 17, roof: 27 },
  { x: -17, z: -17, roof: 16 },
  { x: 17, z: -17, roof: 23 },
] as const;

function towerDistance(x: number, z: number): number {
  return Math.min(...TOWERS.map((t) => Math.hypot(x - t.x, z - t.z)));
}

/** How far each wall column climbs into the uneven rock above y = 0. */
function grip(k: Kit, x: number, z: number): number {
  return Math.round(
    4 + k.ctx.noise(x, z, { scale: 7, octaves: 2, salt: 3 }) * 6,
  );
}

/** Outer face of the curtain: splayed into the rock, flared at the foot. */
function curtainRadius(y: number): number {
  if (y >= -5) return 19;
  if (y === -6) return 18;
  if (y >= -13) return 17;
  return y === -14 ? 18 : 19;
}

function curtain(k: Kit): void {
  const { m } = k;
  k.solid(
    [-19, 19, -17, 0, -19, 19],
    (x, y, z) => {
      const d = square(x, z);
      return d <= curtainRadius(y) && (d > 15 || y === -17 || y >= -1);
    },
    { material: m.tuff, stairs: "tuff_brick_stairs" },
  );
  k.each([-15, 15, -16, -2, -15, 15], (x, y, z) => {
    k.set(x, y, z, k.air);
  });
  // Rough stone that grips the rock.
  k.each([-19, 19, 1, 10, -19, 19], (x, y, z) => {
    // The column over the stair belongs to the shaft parts.
    if ((square(x, z) > 4 || y <= 7) && y <= grip(k, x, z))
      k.set(x, y, z, m.grip);
  });
  k.each([-19, 19, -22, -16, -19, 19], (x, y, z) => {
    if (square(x, z) !== 19) return;
    if (y === -17) k.set(x, y, z, m.pale);
    else if (y === -16) k.set(x, y, z, m.frame);
    else if (y === -18) k.set(x, y, z, m.tuff);
    else if (towerDistance(x, z) > 5 && k.merlon(x, z, 19, false))
      k.set(x, y, z, y === -19 ? m.frame : m.pale);
  });
}

/** How far out a buttress stands at a height. */
function buttressReach(y: number): number {
  return Math.min(23, 18 + Math.floor((y + 13) / 3));
}

/** How high a buttress still stands in the rock at a column; always above 0. */
function buttressStands(k: Kit, x: number, z: number): number {
  return 2 + k.ctx.noise(x, z, { scale: 4, salt: 9 }) * 8;
}

/** Dressed stone in the open, rough stone inside the rock. */
function buttressStone(k: Kit, y: number): Material {
  return y > 0 ? k.m.grip : k.m.frame;
}

/** One course of a buttress: a slice across it at one height. */
function buttressCourse(
  k: Kit,
  face: (typeof FACES)[number],
  u: number,
  y: number,
): void {
  const { m } = k;
  const front = buttressReach(y);
  const overhangs = buttressReach(y - 1) < front;
  const body = buttressStone(k, y);
  const corbel = k.stair("polished_tuff_stairs", INWARD[face], "top");
  for (let du = -1; du <= 1; du += 1) {
    const nose = overhangs ? corbel : du === 0 ? m.pale : body;
    for (let d = 17; d <= front; d += 1) {
      const [x, z] = onFace(face, u + du, d);
      if (buttressStands(k, x, z) >= y)
        k.set(x, y, z, d === front ? nose : body);
    }
  }
}

/** Buttresses that lean outward as they climb and vanish into the rock. */
function buttresses(k: Kit): void {
  for (const face of FACES)
    for (const u of [-6, 6])
      for (let y = -13; y <= 8; y += 1) buttressCourse(k, face, u, y);
}

type Tower = (typeof TOWERS)[number];

/** Distance from a tower's own axis, and a box around it between two heights. */
function towerFrame(t: Tower) {
  return {
    dist: (x: number, z: number) => Math.hypot(x - t.x, z - t.z),
    box: (y0: number, y1: number) =>
      [t.x - 7, t.x + 7, y0, y1, t.z - 7, t.z + 7] as const,
  };
}

/** Outer face of a tower: straight shaft, flared head. */
function towerRadius(y: number): number {
  if (y >= -24) return 4.5;
  return y === -25 ? 5 : 5.5;
}

function towerShell(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, box } = towerFrame(t);
  k.each(box(1, 9), (x, y, z) => {
    if (dist(x, z) <= 4.5 && y <= grip(k, x, z)) k.set(x, y, z, m.grip);
  });
  k.solid(box(-31, 0), (x, y, z) => dist(x, z) <= towerRadius(y), {
    material: m.tuff,
    stairs: "tuff_brick_stairs",
    centre: [t.x, t.z],
  });
  k.each(box(-34, 0), (x, y, z) => {
    const d = dist(x, z);
    if (d > 3.5 && d <= 4.5 && (y === -8 || y === -19)) k.set(x, y, z, m.pale);
    if (d <= 4.5 || d > 5.5) return;
    if (y === -27 || y === -30) k.set(x, y, z, m.pale);
  });
}

function towerRoof(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, box } = towerFrame(t);
  // The roof: a slightly hollow cone aimed at the void.
  const cone = (y: number) => 6.5 * ((t.roof + 31 + y) / t.roof) ** 0.92;
  k.solid(
    box(-31 - t.roof + 1, -31),
    (x, y, z) => dist(x, z) <= Math.max(0.5, cone(y)),
    { material: m.roof, stairs: "deepslate_tile_stairs", centre: [t.x, t.z] },
  );
  // Pale hips and a collar give the dark cone its volume.
  k.each(box(-31 - t.roof + 2, -32), (x, y, z) => {
    const r = Math.max(0.5, cone(y));
    const d = dist(x, z);
    if (d > r || d <= r - 1) return;
    const a = Math.abs(x - t.x);
    const b = Math.abs(z - t.z);
    if (y === -31 - Math.round(t.roof * 0.45)) k.set(x, y, z, m.frame);
    else if (Math.min(a, b) === 0) k.set(x, y, z, m.frame);
  });
  const end = -31 - t.roof;
  k.set(t.x, end + 1, t.z, m.pale);
  k.set(t.x, end, t.z, m.pale);
  k.set(t.x, end - 1, t.z, m.chain);
  k.set(t.x, end - 2, t.z, m.lampHung);
}

/** Hollows out the tower and opens its door into the corner of the court. */
function towerChambers(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, box } = towerFrame(t);
  // Two rooms: one level with the court, a lookout in the head below it.
  k.each(box(-29, -10), (x, y, z) => {
    if (y !== -17 && dist(x, z) <= 3.5) k.set(x, y, z, k.air);
  });
  k.each(box(-17, -17), (x, y, z) => {
    if (dist(x, z) <= 3.5) k.set(x, y, z, m.floor);
  });
  k.each(box(-30, -30), (x, y, z) => {
    if (dist(x, z) <= 3.5) k.set(x, y, z, m.floor);
  });
  const sx = Math.sign(t.x);
  const sz = Math.sign(t.z);
  k.each(box(-16, -13), (x, y, z) => {
    const a = x * sx;
    const b = z * sz;
    if (a < 17 && b < 17 && Math.abs(a - b) <= (y === -13 ? 0 : 1))
      k.set(x, y, z, k.air);
  });
}

function towerFittings(k: Kit, t: Tower): void {
  const { m, mat } = k;
  const sx = Math.sign(t.x);
  const sz = Math.sign(t.z);
  // Ladder on the outer wall, slits in the head.
  const lx = t.x + sx * 3;
  k.box([t.x + sx * 4, t.x + sx * 4, -29, -16, t.z, t.z], m.frame);
  for (let y = -29; y <= -17; y += 1) {
    k.set(
      lx,
      y,
      t.z,
      mat.block("ladder", { facing: sx > 0 ? "west" : "east" }),
    );
  }
  for (const [dx, dz] of [
    [0, sz],
    [0, -sz],
    [-sx, 0],
  ] as const) {
    for (let d = 4; d <= 6; d += 1)
      k.box(
        [t.x + dx * d, t.x + dx * d, -28, -26, t.z + dz * d, t.z + dz * d],
        k.air,
      );
    k.box(
      [t.x + dx * 4, t.x + dx * 4, -28, -26, t.z + dz * 4, t.z + dz * 4],
      m.bars,
    );
  }
  // Tall slit on the outward side of the court-level room.
  for (let d = 4; d <= 5; d += 1) {
    const z = t.z + sz * d;
    k.box([t.x, t.x, -15, -11, z, z], k.air);
  }
  k.box([t.x, t.x, -15, -11, t.z + sz * 4, t.z + sz * 4], m.glass);
  k.pendant(t.x, -10, t.z, 2);
  k.pendant(t.x, -18, t.z, 8);
}

/** Each tower room has one job. */
function towerRooms(k: Kit): void {
  const { mat, set } = k;
  const shelf = mat.block("bookshelf");
  // front-right: library
  for (const z of [15, 16, 18, 19]) k.box([20, 20, -16, -14, z, z], shelf);
  set(18, -16, 19, mat.block("lectern", { facing: "north" }));
  // front-left: quarters
  set(-19, -16, 19, mat.block("gray_bed", { part: "head", facing: "west" }));
  set(-18, -16, 19, mat.block("gray_bed", { part: "foot", facing: "west" }));
  set(-17, -16, 20, mat.block("barrel", { facing: "up" }));
  // back-left: stores
  for (const [x, z] of [
    [-17, -20],
    [-18, -19],
    [-19, -19],
  ] as const)
    set(x, -16, z, mat.block("barrel", { facing: "up" }));
  set(-18, -15, -19, mat.block("barrel", { facing: "up" }));
  // back-right: shrine
  set(17, -16, -20, mat.block("chiseled_tuff_bricks"));
  set(17, -15, -20, mat.block("skeleton_skull", { rotation: "0" }));
  set(18, -16, -19, mat.block("white_candle", { candles: "3", lit: "false" }));
  set(16, -16, -19, mat.block("white_candle", { candles: "2", lit: "false" }));
  // Small finds wait in two of the lookouts.
  set(-17, -29, 20, mat.block("chest", { facing: "north" }));
  set(17, -29, -20, mat.block("chest", { facing: "south" }));
}

function courtFloor(k: Kit): void {
  const { m, set } = k;
  k.each([-15, 15, -17, -17, -15, 15], (x, y, z) => {
    const d = square(x, z);
    const a = Math.abs(x);
    const b = Math.abs(z);
    if (d < 3) return;
    set(
      x,
      y,
      z,
      d === 15 || d === 3 || d === 11
        ? m.frame
        : (a === b && d < 11) || (Math.min(a, b) === 0 && d < 11)
          ? m.pale
          : d > 11
            ? "deepslate_tiles"
            : m.floor,
    );
  });
  k.box([-2, 2, -17, -17, -2, 2], k.air);
}

/** A pier is stout at the foot and spreads into the ceiling. */
function pierRadius(y: number): number {
  if (y <= -15) return 1.5;
  return y <= -8 ? 1.1 : 1.1 + (y + 8) * 0.75;
}

function courtPier(k: Kit, sx: number, sz: number): void {
  const { m, set } = k;
  const cx = 9 * sx;
  const cz = 9 * sz;
  k.solid(
    [cx - 6, cx + 6, -16, -2, cz - 6, cz + 6],
    (x, y, z) =>
      Math.hypot(x - cx, z - cz) <= pierRadius(y) && square(x, z) <= 15,
    { material: m.frame, stairs: "polished_tuff_stairs", centre: [cx, cz] },
  );
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const)
    set(cx + dx, -11, cz + dz, m.pale);
  // A lamp on a bracket faces each tower door, and two light the aisles.
  for (const [dx, dz] of [
    [2, 0],
    [0, 2],
    [-2, 0],
    [0, -2],
  ] as const) {
    set(
      cx + dx,
      -13,
      cz + dz,
      k.stair("polished_tuff_stairs", INWARD[sideOf(dx, dz)], "top"),
    );
    set(cx + dx, -12, cz + dz, m.lamp);
  }
}

/** Ceiling ribs between the piers. */
function courtCeiling(k: Kit): void {
  const { m } = k;
  for (const line of [-9, 9]) {
    k.box([-15, 15, -2, -2, line, line], m.dark);
    k.box([line, line, -2, -2, -15, 15], m.dark);
  }
  for (const a of [-13, -5, 5, 13]) {
    for (const b of [-13, 0, 13]) {
      if (Math.abs(a) === 13 && Math.abs(b) === 13) continue;
      k.pendant(a, -2, b, 5);
      if (b !== 0) k.pendant(b, -2, a, 5);
    }
  }
  for (const a of [-12, 12]) for (const b of [-12, 12]) k.pendant(a, -2, b, 9);
}

function courtWalls(k: Kit): void {
  const { m, mat, set } = k;
  for (const face of FACES) {
    // Wall piers and a great upside-down window on every side.
    for (const u of [-8, -4, 4, 8]) {
      const [x, z] = onFace(face, u, 15);
      k.box([x, x, -16, -2, z, z], m.frame);
      set(x, -11, z, m.pale);
    }
    k.lancet(face, { u: 0, y0: -14, y1: -5, hw: 2 }, { outer: 17, inner: 16 });
    for (const u of [-2, 2]) {
      const [x, z] = onFace(face, u, 15);
      set(x, -16, z, mat.block("polished_tuff_wall"));
      set(x, -15, z, m.lamp);
    }
    for (const u of [-10, 10])
      k.lancet(
        face,
        { u: u, y0: -12, y1: -7, hw: 0 },
        { outer: 17, inner: 16 },
      );
  }
}

/** Court: an open fighting floor under four piers that branch into the ceiling. */
function court(k: Kit): void {
  courtFloor(k);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) courtPier(k, sx, sz);
  courtCeiling(k);
  courtWalls(k);
}

export const crown: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  curtain(k);
  buttresses(k);
  for (const t of TOWERS) {
    towerShell(k, t);
    towerRoof(k, t);
    towerChambers(k, t);
    towerFittings(k, t);
  }
  court(k);
  towerRooms(k);
  shaftLining(k, 0);
  spiral(k, 0);
  spiral(k, -8, true);
  spiral(k, -16, true);
  stairRail(k, -16);
};
