import { INWARD, kit, sideOf, square, type Kit, type Part } from "./kit.ts";
import { shaftLining, spiral, stairRail } from "./stair.ts";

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
  // Front slits, pale below as on the keep.
  k.box([cx, cx, 2, 4, cz + 3, cz + 3], m.bars);
  set(cx, 1, cz + 3, m.pale);
  if (height > 12) k.box([cx, cx, 8, 10, cz + 3, cz + 3], k.air);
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
    const fall = (x + 8) / 16 + (6 - z) / 28;
    const top = standing(k, x, z) - Math.round(fall * 4);
    if (y > top) return;
    const pier = onPier(x, z);
    if (!pier && y > 0 && y < 6 && (z === -8 || Math.abs(x) === 8)) return;
    set(x, y, z, pier ? m.frame : y === 4 ? m.pale : m.tuff);
  });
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

/** Tall tower: ladder to what is left of its top. Short tower: a find. */
function towerContents(k: Kit): void {
  const { m, mat, set } = k;
  for (const sx of [-1, 1]) {
    k.box([6 * sx, 6 * sx, 0, 1, 2, 4], k.air);
    set(6 * sx, 2, 3, m.pale);
  }
  for (let y = 0; y <= 9; y += 1)
    set(-8, y, 6, mat.block("ladder", { facing: "east" }));
  k.each([-8, -4, 9, 9, 4, 8], (x, y, z) => {
    if (x !== -8 && Math.hypot(x + 6, z - 6) < 2.3)
      set(x, y, z, "dark_oak_planks");
  });
  set(-5, 10, 7, mat.block("barrel", { facing: "up" }));
  set(-6, 10, 5, m.lamp);
  set(6, 0, 7, mat.block("chest", { facing: "north" }));
  set(7, 0, 6, m.lamp);
  set(-5, 0, 7, m.lamp);
}

/** The opening: two posts still carry a broken lintel. */
function shaftOpening(k: Kit): void {
  const { m, set } = k;
  shaftLining(k, -8);
  spiral(k, -8);
  stairRail(k, 0);
  for (const [x, z, h] of [
    [-4, -4, 6],
    [4, -4, 5],
  ] as const) {
    k.box([x, x, 0, h, z, z], m.frame);
    set(x, h, z, m.pale);
  }
  // The towers are cut back beside the steps, so the yard can be reached.
  for (const x of [-4, 4]) {
    k.box([x, x, 0, 2, 4, 4], k.air);
    set(x, 3, 4, m.pale);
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
  k.box([-3, 0, 7, 7, -4, -4], m.dark);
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
    [6, 0, "calcite"],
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
  roundTower(k, [-6, 6], 15);
  roundTower(k, [6, 6], 9);
  gateArch(k);
  portcullis(k);
  towerContents(k);
  shaftOpening(k);
  yardDetails(k);
};
