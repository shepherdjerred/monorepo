/** The crown's court: a ruined fighting floor under a grand flight. */
import { INWARD, sideOf, square, type Kit } from "./kit.ts";
import { arrival, stairHead, warderStair, type StairStyle } from "./stair.ts";

const STYLE: StairStyle = {
  tread: "polished_andesite_slab",
  string: "polished_andesite",
  rail: "stone_brick_wall",
  post: "stone_brick_wall",
};

/** Pale flags in a dark grid, with a worn track from the stair to the door. */
function courtFloor(k: Kit): void {
  const { m, set } = k;
  const flags = k.mat.noise(
    [
      ["smooth_stone", 5],
      ["polished_andesite", 3],
      ["stone_bricks", 1],
      ["cracked_stone_bricks", 1],
    ],
    { scale: 2 },
  );
  k.each([-15, 15, -17, -17, -15, 15], (x, y, z) => {
    const d = square(x, z);
    if (d < 3) set(x, y, z, k.air);
    else if (d === 15 || d === 3) set(x, y, z, m.frame);
    else set(x, y, z, x % 5 === 0 || z % 5 === 0 ? "deepslate_tiles" : flags);
  });
}

/** A pier is stout at the foot and spreads into the ceiling. */
function pierRadius(y: number): number {
  if (y <= -15) return 1.5;
  return y <= -8 ? 1.1 : 1.1 + (y + 8) * 0.75;
}

/** One pier; the front right one has lost its middle. */
function courtPier(k: Kit, sx: number, sz: number): void {
  const { m, set } = k;
  const cx = 9 * sx;
  const cz = 9 * sz;
  const broken = sx > 0 && sz > 0;
  const gone = (x: number, y: number, z: number) => {
    const ragged = k.ctx.noise(x * 4, z * 4, { scale: 3, salt: 17 }) * 3;
    return broken && y > -14 + ragged && y < -5 - ragged;
  };
  k.solid(
    [cx - 6, cx + 6, -16, -2, cz - 6, cz + 6],
    (x, y, z) =>
      Math.hypot(x - cx, z - cz) <= pierRadius(y) &&
      square(x, z) <= 15 &&
      !gone(x, y, z),
    { material: m.frame, stairs: "polished_tuff_stairs", centre: [cx, cz] },
  );
  if (broken) return;
  // A lamp on a bracket faces each tower door, and two light the aisles.
  for (const [dx, dz] of [
    [2, 0],
    [0, 2],
    [-2, 0],
    [0, -2],
  ] as const) {
    const side = INWARD[sideOf(dx, dz)];
    set(cx + dx, -13, cz + dz, k.stair("polished_tuff_stairs", side, "top"));
    set(cx + dx, -12, cz + dz, m.lamp);
  }
}

/** A lamp wheel: an iron ring on four chains, the big light of its side. */
function lampWheel(
  k: Kit,
  [cx, cz]: readonly [number, number],
  y: number,
): void {
  const { m, mat, set } = k;
  const rim = mat.block("polished_blackstone_brick_slab", { type: "top" });
  k.each([cx - 4, cx + 4, y, y, cz - 4, cz + 4], (x, cy, z) => {
    const a = Math.abs(x - cx);
    const b = Math.abs(z - cz);
    const d = Math.hypot(a, b);
    if (d > 4.3) return;
    if (Math.min(a, b) === 0) set(x, cy, z, m.dark);
    else if (d > 3.1) set(x, cy, z, rim);
    if (Math.min(a, b) === 0 && a + b > 0) set(x, cy - 1, z, m.lampHung);
  });
  k.box([cx, cx, y + 1, -2, cz, cz], m.chain);
  set(cx, y - 1, cz, "sea_lantern");
}

function courtCeiling(k: Kit): void {
  const { m } = k;
  for (const line of [-9, 9]) {
    k.box([-15, 15, -2, -2, line, line], m.dark);
    k.box([line, line, -2, -2, -15, 15], m.dark);
  }
  for (const a of [-13, 13]) for (const b of [-13, 13]) k.pendant(a, -2, b, 8);
  for (const a of [-13, 13]) k.pendant(a, -2, 0, 6);
  lampWheel(k, [-9, 0], -6);
  lampWheel(k, [0, 11], -6);
}

/** Gallery from the foot of the stair round the right to the back. */
function onGallery(x: number, z: number): boolean {
  const d = square(x, z);
  return d >= 4 && d <= 6 && x >= -3;
}

function gallery(k: Kit): void {
  const { m, set } = k;
  k.each([-3, 6, -10, -8, -6, 6], (x, y, z) => {
    if (!onGallery(x, z)) return;
    const d = square(x, z);
    if (y === -9) set(x, y, z, d === 6 ? m.frame : "smooth_stone");
    else if (y === -10 && d === 6)
      set(
        x,
        y,
        z,
        k.stair("polished_tuff_stairs", INWARD[sideOf(x, z)], "top"),
      );
    else if (
      y === -8 &&
      (d === 6 || x === -3) &&
      !(z === -6 && x > -3 && x < 3)
    )
      set(x, y, z, STYLE.rail);
  });
  // Its left half fell long ago; stubs of it still stick out of the edge.
  for (const [x, z] of [
    [-4, 5],
    [-4, 4],
    [-5, 4],
    [-4, -5],
  ] as const)
    set(x, -9, z, m.frame);
  for (const [x, z] of [
    [6, 6],
    [6, -6],
    [6, 0],
  ] as const) {
    k.box([x, x, -16, -10, z, z], m.frame);
    set(x, -8, z, m.frame);
    set(x, -7, z, m.lamp);
  }
}

/** One step of the grand flight, with its side walls and its vault. */
function grandStep(k: Kit, i: number): void {
  const { m, set } = k;
  const z = -7 - i;
  const y = -9 - i;
  for (let x = -2; x <= 2; x += 1)
    set(x, y, z, k.stair("polished_andesite_stairs", "front", "bottom"));
  for (const x of [-3, 3]) {
    set(x, y, z, m.frame);
    set(x, y + 1, z, STYLE.rail);
  }
  if (y > -16) k.box([-3, 3, Math.max(-16, y - 2), y - 1, z, z], m.crown);
}

/** The grand flight drops straight toward the chapel window. */
function grandFlight(k: Kit): void {
  for (let i = 0; i < 8; i += 1) grandStep(k, i);
  // Two lamps under the vault of the flight, and one by the broken pier.
  for (const z of [-8, -10]) k.pendant(0, z === -8 ? -13 : -15, z, 0);
  k.set(12, -16, 12, k.m.frame);
  k.set(12, -15, 12, k.m.lamp);
  k.set(11, -15, 7, k.m.lamp);
  k.set(9, -15, 1, k.m.lamp);
  k.set(9, -16, 1, k.m.frame);
  for (const x of [-3, 3]) {
    k.box([x, x, -16, -16, -14, -14], k.m.frame);
    k.set(x, -15, -14, k.m.frame);
    k.set(x, -14, -14, k.m.lamp);
  }
}

/** A drum of the fallen pier, lying along x. */
function drum(k: Kit, [x0, x1]: readonly [number, number], z: number): void {
  const { m } = k;
  k.box([x0, x1, -16, -14, z - 1, z + 1], m.frame);
  for (const s of [-1, 1] as const) {
    const up = s > 0 ? "back" : "front";
    k.box(
      [x0, x1, -14, -14, z + s, z + s],
      k.stair("polished_tuff_stairs", up, "bottom"),
    );
    k.box(
      [x0, x1, -16, -16, z + s, z + s],
      k.stair("polished_tuff_stairs", up, "top"),
    );
  }
}

/** Loose stone and broken walls: knee and chest high, never in a line. */
function cover(k: Kit): void {
  const { mat, set } = k;
  for (const [x, y, z, id] of [
    [4, -16, 8, "polished_tuff_slab"],
    [3, -16, 10, "tuff_bricks"],
    [-5, -16, 13, "polished_tuff_slab"],
    [11, -16, 11, "tuff_brick_slab"],
    [11, -16, 7, "polished_tuff"],
    [12, -16, 8, "polished_tuff_slab"],
    [-4, -16, 5, "polished_tuff_slab"],
    [-6, -16, 5, "stone_brick_slab"],
    [-4, -16, -6, "stone_bricks"],
    [-5, -16, -5, "stone_brick_slab"],
    [12, -16, -3, "stone_brick_slab"],
    [11, -16, -2, "stone_bricks"],
  ] as const)
    set(x, y, z, mat.block(id));
  // Two lengths of the old gallery wall, on the open left side.
  k.box([-13, -11, -16, -16, 4, 4], "stone_bricks");
  k.box([-13, -12, -15, -15, 4, 4], "stone_brick_wall");
  k.box([-10, -10, -16, -15, -6, -4], "stone_bricks");
  set(-10, -15, -4, mat.block("stone_brick_slab"));
  set(-11, -16, -4, mat.block("stone_brick_slab"));
  // And one on the right, toward the door.
  k.box([11, 13, -16, -16, 1, 1], "stone_bricks");
  k.box([12, 13, -15, -15, 1, 1], "stone_brick_wall");
}

/**
 * The stair from the gate ends at a broken gallery. From there a grand flight
 * runs to the back, and the stair down starts on the far side, at the front.
 */
export function court(k: Kit): void {
  courtFloor(k);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) courtPier(k, sx, sz);
  courtCeiling(k);
  arrival(k, STYLE, { capped: false, open: true });
  gallery(k);
  grandFlight(k);
  drum(k, [4, 7], 12);
  drum(k, [-3, 1], 12);
  cover(k);
  stairHead(k, -16, STYLE, false);
  warderStair(k, -16, STYLE);
}
