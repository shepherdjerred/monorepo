import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { INWARD, kit, sideOf, square, type Kit, type Part } from "./kit.ts";
import { shaftHead, shaftLining, stairHead, type StairStyle } from "./stair.ts";

const STYLE: StairStyle = {
  tread: "polished_tuff_slab",
  string: "polished_tuff",
  rail: "polished_tuff_wall",
  post: "polished_tuff_wall",
};

/** Ruin line: how high masonry still stands at a column, from 2 to 10. */
function standing(k: Kit, x: number, z: number): number {
  return Math.round(
    2 + k.ctx.noise(x, z, { scale: 6, octaves: 2, salt: 5 }) * 8,
  );
}

function roundTower(
  k: Kit,
  [cx, cz]: readonly [number, number],
  height: number,
): void {
  const { m, set } = k;
  const dist = (x: number, z: number) => Math.hypot(x - cx, z - cz);
  k.each([cx - 4, cx + 4, -5, height + 3, cz - 4, cz + 4], (x, y, z) => {
    const d = dist(x, z);
    if (d > 3.5) return;
    if (y < 0) {
      set(x, y, z, y === -1 && d < 2.2 ? m.floor : m.grip);
      return;
    }
    const top =
      height -
      Math.round(
        k.ctx.noise(x * 2, z * 2, { scale: 5, octaves: 2, salt: 8 }) * 5,
      );
    if (d < 2.3) set(x, y, z, k.air);
    else if (y <= top) set(x, y, z, y === 6 ? m.pale : m.tuff);
  });
  // A corbelled ring where the parapet was, if the tower still reaches it.
  const ring = height - 4;
  k.each([cx - 4, cx + 4, ring, ring + 2, cz - 4, cz + 4], (x, y, z) => {
    const d = dist(x, z);
    if (d <= 3.5 || d > 4.3 || z > 9) return;
    const broken = k.ctx.noise(x, z, { scale: 3, salt: 6 }) > 0.62;
    if (broken || (y === ring + 2 && (x + z) % 2 === 0)) return;
    const side = INWARD[sideOf(x, z, cx, cz)];
    set(
      x,
      y,
      z,
      y === ring ? k.stair("tuff_brick_stairs", side, "top") : m.frame,
    );
  });
  // Slits to the front, the road side and the yard, in two storeys.
  const out = Math.sign(cx);
  const storeys = height > 12 ? [2, 10] : [2];
  for (const y of storeys) {
    k.box([cx, cx, y, y + 2, cz + 3, cz + 3], m.bars);
    set(cx, y - 1, cz + 3, m.frame);
    k.box([cx + out * 3, cx + out * 3, y, y + 2, cz - 1, cz - 1], m.bars);
    set(cx + out * 3, y - 1, cz - 1, m.frame);
  }
  if (height > 12) k.box([cx, cx, 11, 12, cz - 3, cz - 3], m.bars);
}

/** Foundation and paved floor. */
function paving(k: Kit): void {
  const { m, set } = k;
  k.each([-9, 9, -4, -1, -8, 9], (x, y, z) => {
    if (square(x, z) < 3) return;
    const wear = k.ctx.noise(x, z, { scale: 4, salt: 2 });
    if (Math.abs(x) > 8 && y > -2 && z < 3) return;
    set(
      x,
      y,
      z,
      y < -1
        ? m.grip
        : wear > 0.62
          ? "cobbled_deepslate"
          : (x + z) % 2 === 0
            ? m.floor
            : "deepslate_tiles",
    );
  });
  k.box([-8, 8, 0, 6, -7, 9], k.air);
}

/** Piers stand proud of the yard walls every fourth block. */
function onPier(x: number, z: number): boolean {
  return (Math.abs(x) === 8 && z % 4 === 0) || (z === -8 && x % 4 === 0);
}

/** Side and back walls of the gatehouse, broken toward the back right. */
function yardWalls(k: Kit): void {
  const { m, set } = k;
  k.each([-8, 8, 0, 9, -8, 6], (x, y, z) => {
    const side = Math.abs(x) >= 7;
    const back = z <= -7;
    if (!side && !back) return;
    if (back && Math.abs(x) <= 4) return;
    const fall = (x + 8) / 16 + (6 - z) / 28;
    const top = standing(k, x, z) - Math.round(fall * 4);
    if (y > Math.max(top, 2)) return;
    const pier = onPier(x, z);
    if (!pier && y > 0 && y < 6 && (z === -8 || Math.abs(x) === 8)) return;
    set(x, y, z, pier || y === 4 ? m.frame : m.tuff);
  });
}

/** The back left corner still stands: a square turret with a stepped head. */
function rearCorner(k: Kit): void {
  const { m, set } = k;
  k.each([-9, -5, -2, 13, -9, -5], (x, y, z) => {
    const rim = x === -9 || x === -5 || z === -9 || z === -5;
    if (rim && y < 9) return;
    const wear = k.ctx.noise(x * 2, z * 2, { scale: 4, salt: 14 }) * 5;
    if (y > 13 - Math.round(wear) + (x + z < -15 ? 2 : 0)) return;
    if (y === 9 && rim) {
      set(
        x,
        y,
        z,
        k.stair("tuff_brick_stairs", INWARD[sideOf(x, z, -7, -7)], "top"),
      );
      return;
    }
    if (!rim && y > 10) return;
    set(x, y, z, rim && y === 10 ? m.pale : m.tuff);
  });
  for (const [x, z] of [
    [-8, -7],
    [-7, -8],
  ] as const) {
    k.box([x, x, 3, 6, z, z], k.air);
    set(x, 2, z, m.frame);
  }
  k.box([-7, -7, 3, 6, -7, -7], m.deep);
}

/** How high a stone of the rear arch sits, and whether it survived. */
function onRearArch(x: number, y: number): boolean {
  const a = Math.abs(x);
  if (a >= 3) return y <= (x < 0 ? 8 : 6);
  // The crown of the arch fell; the left half still springs toward it.
  return x < 1 && y >= 7 - a && y <= 8 - Math.max(0, x + 1);
}

/** The broken arch that led out of the back of the yard. */
function rearArch(k: Kit): void {
  const { m, set } = k;
  k.each([-4, 4, 0, 8, -8, -7], (x, y, z) => {
    if (!onRearArch(x, y)) return;
    const a = Math.abs(x);
    set(x, y, z, a === 3 || (a < 3 && y === 7 - a) ? m.frame : m.tuff);
  });
  for (const [x, z, id] of [
    [1, -6, "tuff_bricks"],
    [2, -5, "tuff_brick_slab"],
    [2, -6, "polished_tuff_slab"],
    [-2, -6, "polished_tuff_slab"],
  ] as const)
    set(x, 0, z, k.mat.block(id));
}

/** The gate arch narrows to a point at y 5. */
function archHalfWidth(y: number): number {
  return Math.min(2, 5 - y);
}

/** What is left of the arch's battlement: whole on the left, low on the right. */
function onMerlon(x: number, y: number, z: number): boolean {
  return z === 8 && Math.abs(x) % 2 === 1 && (y === 8 || x < 0);
}

/** Gate arch between the towers with its battlement above. */
function gateArch(k: Kit): void {
  const { m, set } = k;
  k.each([-3, 3, 0, 9, 5, 8], (x, y, z) => {
    if (y <= 5 && Math.abs(x) <= archHalfWidth(y)) {
      set(x, y, z, k.air);
      return;
    }
    if (y >= 8 && !onMerlon(x, y, z)) return;
    const ring = z === 8 && y <= 6 && Math.abs(x) <= (y >= 5 ? 1 : 3);
    set(x, y, z, ring || y === 9 ? m.pale : m.tuff);
  });
}

/** The portcullis hangs half way down, with one bar gone. */
function portcullis(k: Kit): void {
  const { m } = k;
  for (const [x, bottom] of [
    [-2, 3],
    [-1, 3],
    [0, 3],
    [2, 2],
  ] as const) {
    k.box([x, x, bottom, 5 - Math.abs(x), 7, 7], m.bars);
  }
}

/** The sectors of the turret stair, in climbing order from its foot. */
const TURN: readonly (readonly [number, number])[] = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
  [1, 0],
  [1, -1],
  [0, -1],
];

/**
 * A winding stair that fills the tall tower from wall to wall: half a block
 * per sector, and three sectors of floor at its head. Under the edge of the floor
 * you still take a step up, so the sectors before it stay open.
 */
function turretStair(k: Kit): void {
  const { m, mat, set } = k;
  const sector = (i: number, y: number, block: Material) => {
    const [a, b] = TURN[i % 8] ?? [0, 0];
    set(-6 + a, y, 6 + b, block);
    if (a !== 0) set(-6 + 2 * a, y, 6 + b, block);
    if (b !== 0) set(-6 + a, y, 6 + 2 * b, block);
  };
  for (let i = 0; i < 19; i += 1) {
    const type = i % 2 === 0 ? "bottom" : "top";
    sector(i, Math.floor(i / 2), mat.block(STYLE.tread, { type }));
  }
  for (let i = 19; i < 22; i += 1)
    sector(i, 9, mat.block("dark_oak_slab", { type: "top" }));
  // Its post ends a whole block over the floor: a lamp there would be a step.
  for (let y = 0; y <= 10; y += 1)
    set(-6, y, 6, y % 4 === 2 && y < 10 ? "sea_lantern" : m.dark);
  set(-6, 11, 6, m.lamp);
  // The side of the floor over the stair: a rail and a barrel.
  set(-4, 10, 6, STYLE.rail);
  set(-5, 10, 6, mat.block("barrel", { facing: "up" }));
}

/** Tall tower: a stair to what is left of its top. Short tower: a find. */
function towerContents(k: Kit): void {
  const { m, mat, set } = k;
  for (const sx of [-1, 1]) {
    k.box([6 * sx, 6 * sx, 0, 1, 2, 4], k.air);
    set(6 * sx, 2, 3, m.frame);
  }
  turretStair(k);
  set(6, 0, 7, mat.block("chest", { facing: "north" }));
  set(7, 0, 6, m.lamp);
  set(-5, 0, 7, m.lamp);
}

/** The sign of the house: a small spire that hangs point down over the stair. */
function hangingSpire(k: Kit): void {
  const { m, set } = k;
  k.box([-4, 4, 7, 7, -4, -4], m.dark);
  set(4, 6, -4, m.frame);
  k.solid(
    [-1, 1, 4, 6, -5, -3],
    (x, y, z) => Math.abs(x) + Math.abs(z + 4) <= Math.max(0, y - 4),
    {
      material: m.roof,
      stairs: "deepslate_tile_stairs",
      centre: [0, -4],
    },
  );
  set(0, 3, -4, m.pale);
  set(0, 2, -4, m.lampHung);
}

/** The opening: two posts still carry a broken lintel. */
function shaftOpening(k: Kit): void {
  const { m, set } = k;
  shaftLining(k, -8);
  shaftHead(k, -8);
  stairHead(k, 0, STYLE);
  for (const [x, z, h] of [
    [-4, -4, 6],
    [4, -4, 5],
  ] as const) {
    k.box([x, x, 0, h, z, z], m.frame);
    set(x, h, z, m.frame);
  }
  // The towers are cut back beside the steps, so the yard can be reached.
  for (const x of [-4, 4]) {
    k.box([x, x, 0, 2, 4, 4], k.air);
    set(x, 3, 4, m.frame);
  }
  k.box([-4, -4, 7, 7, -4, 4], m.dark);
  for (const z of [-3, 3])
    set(
      -4,
      6,
      z,
      k.stair(
        "polished_blackstone_brick_stairs",
        z < 0 ? "back" : "front",
        "top",
      ),
    );
  k.pendant(-4, 6, 0, 1);
  hangingSpire(k);
}

/** Rubble in the yard, and the step and beacons by the road. */
function yardDetails(k: Kit): void {
  const { m, mat, set } = k;
  // Fallen stone.
  for (const [x, z, b] of [
    [5, -5, "tuff_brick_slab"],
    [6, -4, "polished_tuff_slab"],
    [5, -3, "tuff_bricks"],
    [6, -5, "calcite"],
    [3, -6, "tuff_brick_stairs"],
    [6, 0, "polished_tuff"],
    [-5, -5, "tuff_brick_slab"],
  ] as const)
    set(x, 0, z, mat.block(b));
  set(-6, 0, -5, m.lamp);
  set(4, 0, -6, m.lamp);
  // Front step and beacons by the road.
  for (let x = -3; x <= 3; x += 1) set(x, -1, 9, m.frame);
  for (const x of [-3, 3]) {
    set(x, 0, 9, mat.block("polished_tuff_wall"));
    set(x, 1, 9, m.lamp);
  }
}

export const gate: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  paving(k);
  yardWalls(k);
  rearCorner(k);
  rearArch(k);
  roundTower(k, [-6, 6], 15);
  roundTower(k, [6, 6], 9);
  gateArch(k);
  portcullis(k);
  towerContents(k);
  shaftOpening(k);
  yardDetails(k);
};
