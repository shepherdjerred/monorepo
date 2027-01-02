import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { FACES, kit, onFace, type Kit, type Part } from "./kit.ts";
import { arrival, type StairStyle } from "./stair.ts";
import { name } from "./posts.ts";

const STYLE: StairStyle = {
  tread: "polished_blackstone_slab",
  string: "polished_blackstone_bricks",
  rail: "light_blue_stained_glass_pane",
  post: "polished_blackstone_wall",
};

const rd = (x: number, z: number) => Math.hypot(x, z);

/** How far the ribs of the spire stand from the axis at a height. */
function spireRadius(y: number): number {
  return 1.2 + 10.4 * ((y + 40) / 22) ** 0.85;
}

/** Openwork spire: eight ribs closing on a spike, so the void shows between. */
function spire(k: Kit): void {
  const { m, mat, set } = k;
  k.each([-12, 12, -40, -18, -12, 12], (x, y, z) => {
    const r = spireRadius(y);
    const d = rd(x, z);
    if (Math.abs(d - r) > 1.15) return;
    const a = Math.abs(x);
    const b = Math.abs(z);
    const offCardinal = Math.min(a, b);
    const offDiagonal = Math.abs(a - b) / Math.SQRT2;
    const ring = y === -24 || y === -31;
    if (ring || offCardinal <= 1 || offDiagonal <= 0.8) {
      set(x, y, z, ring || a === b || offCardinal === 0 ? m.frame : m.black);
    }
  });
  k.solid(
    [-3, 3, -54, -38, -3, 3],
    (x, y, z) => rd(x, z) <= Math.max(0.4, 2.7 * ((y + 54) / 16)),
    { material: m.black, stairs: "polished_blackstone_brick_stairs" },
  );
  set(0, -53, 0, m.pale);
  set(0, -54, 0, m.pale);
  set(0, -55, 0, mat.block("waxed_oxidized_lightning_rod", { facing: "down" }));
  for (const face of FACES) {
    const [x, z] = onFace(face, 0, Math.round(spireRadius(-31)) - 1);
    set(x, -31, z, m.dark);
    set(x, -30, z, m.lamp);
    const [hx, hz] = onFace(face, 0, Math.round(spireRadius(-24)) - 1);
    set(hx, -24, hz, m.dark);
    set(hx, -23, hz, m.lamp);
  }
}

function roomRadius(y: number): number {
  return y >= -3 || y < -15 ? 12.4 : 11.4;
}

function roomShell(k: Kit): void {
  const { m, set } = k;
  k.solid(
    [-13, 13, -17, -2, -13, 13],
    (x, y, z) => rd(x, z) <= roomRadius(y) && (rd(x, z) > 9.6 || y === -17),
    { material: m.black, stairs: "polished_blackstone_brick_stairs" },
  );
  k.each([-10, 10, -16, -2, -10, 10], (x, y, z) => {
    if (rd(x, z) <= 9.6) set(x, y, z, k.air);
  });
  k.each([-10, 10, -2, -2, -10, 10], (x, y, z) => {
    const d = rd(x, z);
    if (d <= 9.6)
      set(
        x,
        y,
        z,
        Math.abs(d - 6) < 0.6 || Math.abs(x) === Math.abs(z) ? m.frame : m.dark,
      );
  });
  // Hanging battlements.
  k.each([-13, 13, -21, -16, -13, 13], (x, y, z) => {
    const d = rd(x, z);
    if (d <= 11.4 || d > 12.4) return;
    const a = Math.round((Math.atan2(z, x) / Math.PI) * 12 + 24);
    if (y === -17) set(x, y, z, m.pale);
    else if (y >= -18) set(x, y, z, m.black);
    else if (a % 2 === 0) set(x, y, z, m.frame);
  });
}

/** Floor: a glass eye over the void in a field dark enough not to compete. */
function glassFloor(k: Kit): void {
  const { m, set } = k;
  k.each([-9, 9, -17, -17, -9, 9], (x, y, z) => {
    const d = rd(x, z);
    if (d > 9.6) return;
    const rib = Math.abs(x) === Math.abs(z) && d > 1;
    if (d <= 4.4) set(x, y, z, rib ? m.frame : m.glassFull);
    else if (d <= 5.4) set(x, y, z, "chiseled_polished_blackstone");
    else set(x, y, z, (x + z) % 2 === 0 ? "deepslate_tiles" : m.black);
  });
}

/** What closes one cell of a pointed opening, in the plane of the wall. */
function infill(k: Kit, face: Dir, u: number, y: number): Material {
  const { m } = k;
  const a = Math.abs(u);
  if (face === "back" && y <= -13) {
    // The barred exit: three wide, three high, in a stone frame.
    return a === 2 || y === -13 ? m.frame : m.bars;
  }
  return u === 0 || y === -12 ? m.frame : m.glass;
}

/**
 * A pointed opening over the void, glazed so that nothing can fly in. The back
 * one holds the barred exit to the balcony instead.
 */
function faceOpening(k: Kit, face: Dir): void {
  // The bridge meets the front wall, so that opening stays below it.
  const spring = face === "front" ? -13 : -9;
  const halfWidth = (y: number) => (y <= spring ? 2 : spring + 2 - y);
  const surround = face === "back" ? k.m.pale : k.m.frame;
  // Glass sits in the inner half of the wall, so the flight passes no gap.
  const plane = face === "back" ? 11 : 10;
  k.each([-3, 3, -16, spring + 3, 9, 12], (u, y, d) => {
    const [x, z] = onFace(face, u, d);
    if (rd(x, z) <= 9.6) return;
    if (Math.abs(u) > halfWidth(y)) {
      if (d === 11) k.set(x, y, z, surround);
    } else k.set(x, y, z, d === plane ? infill(k, face, u, y) : k.air);
  });
}

/** Ribs between the openings, and the openings themselves. */
function faceWalls(k: Kit): void {
  const { m } = k;
  for (const face of FACES) {
    faceOpening(k, face);
    for (const u of [-5, 5]) {
      const [x, z] = onFace(face, u, 11);
      k.box([x, x, -15, -2, z, z], m.frame);
    }
    if (face === "front")
      k.lancet(face, { u: 0, y0: -8, y1: -4, hw: 1 }, { outer: 11, inner: 10 });
  }
}

/** Corner windows in whole glass, with a lamp in each recess. */
function cornerLights(k: Kit): void {
  const { m, set } = k;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.each([6, 9, -16, -11, 6, 9], (a, y, b) => {
        const r = rd(a, b);
        if (r <= 9.6 || r > 11.4 || Math.abs(a - b) > (y === -11 ? 0 : 1))
          return;
        set(a * sx, y, b * sz, r > 10.2 ? m.glassFull : k.air);
      });
      set(7 * sx, -16, 7 * sz, m.frame);
      set(7 * sx, -15, 7 * sz, m.lamp);
    }
  }
}

/** Bridge from the landing to the wall, then a broad flight round the room. */
function descent(k: Kit): void {
  const { m, set } = k;
  arrival(k, STYLE);
  k.each([-2, 2, -9, -9, 4, 9], (x, y, z) => {
    if (rd(x, z) > 9.6) return;
    set(
      x,
      y,
      z,
      Math.abs(x) === 2
        ? k.stair("polished_tuff_stairs", x < 0 ? "right" : "left", "top")
        : Math.abs(x) === 1
          ? m.frame
          : m.floor,
    );
    // The flight leaves the bridge on the right, beside the wall.
    if (x === -2 || (x === 2 && z <= 7)) set(x, -8, z, STYLE.rail);
  });
  flight(k);
}

/** Degrees swept by the flight, and where it starts beside the bridge. */
const SWEEP = { start: 12, turn: 128 };

/** Top surface of the flight at a cell, or null where it does not pass. */
function flightTop(x: number, z: number): number | null {
  const angle = (Math.atan2(x, z) * 180) / Math.PI - SWEEP.start;
  if (angle < 0 || angle > SWEEP.turn || x < 2) return null;
  return -8 - Math.min(15, Math.floor((angle / SWEEP.turn) * 16)) * 0.5;
}

/** A broad flight that sinks clockwise round the wall, railed to the room. */
function flight(k: Kit): void {
  const { m, mat, set } = k;
  k.each([2, 10, 0, 0, -10, 10], (x, _y, z) => {
    const d = rd(x, z);
    const top = flightTop(x, z);
    if (top === null || d > 9.6 || d <= 6.3) return;
    const cell = Math.ceil(top) - 1;
    const half = Number.isInteger(top) ? "top" : "bottom";
    if (cell - 1 >= -16) set(x, cell - 1, z, m.black);
    if (d <= 7.4) {
      set(x, cell, z, STYLE.string);
      if (cell > -16) k.box([x, x, cell + 1, cell + 2, z, z], STYLE.rail);
      return;
    }
    set(x, cell, z, mat.block(STYLE.tread, { type: half }));
    for (let y = cell + 1; y <= cell + 3; y += 1) set(x, y, z, k.air);
  });
}

/** Balcony behind the treasure, shut off by the bars until they are removed. */
function balcony(k: Kit): void {
  const { m, mat, set } = k;
  k.solid(
    [-4, 4, -21, -17, -17, -11],
    (x, y, z) => rd(x, z + 12) <= 4.4 + (y + 17) * 1.1 && z <= -12,
    {
      material: m.black,
      stairs: "polished_blackstone_brick_stairs",
      centre: [0, -12],
    },
  );
  k.each([-4, 4, -17, -16, -16, -12], (x, y, z) => {
    const d = rd(x, z + 12);
    if (d > 4.4) return;
    if (y === -17) set(x, y, z, d > 3.4 ? m.pale : m.floor);
    else if (d > 3.4 && Math.abs(x) > 1)
      set(x, y, z, mat.block("polished_blackstone_brick_wall"));
    else set(x, y, z, k.air);
  });
  for (const x of [-4, 4]) set(x, -15, -12, m.lamp);
}

/** A canopy over the vault: two lit posts and a pale arch. */
function canopy(k: Kit): void {
  const { m, set } = k;
  for (const x of [-2, 2]) {
    k.box([x, x, -16, -13, -9, -9], m.dark);
    set(x, -12, -9, "sea_lantern");
    set(x, -11, -9, m.pale);
  }
  k.box([-1, 1, -10, -10, -9, -9], m.pale);
  set(0, -11, -9, "sea_lantern");
  for (const x of [-2, 2])
    set(
      x,
      -10,
      -9,
      k.stair("polished_tuff_stairs", x < 0 ? "right" : "left", "bottom"),
    );
}

/** Treasure on a dais before the balcony. */
function treasure(k: Kit): void {
  const { m, mat, set } = k;
  k.box([-1, 1, -16, -16, -8, -7], m.dark);
  for (const x of [-2, 2])
    for (const z of [-8, -7])
      set(
        x,
        -16,
        z,
        k.stair(
          "polished_blackstone_brick_stairs",
          x < 0 ? "right" : "left",
          "bottom",
        ),
      );
  for (let x = -1; x <= 1; x += 1)
    set(
      x,
      -16,
      -6,
      k.stair("polished_blackstone_brick_stairs", "back", "bottom"),
    );
  set(0, -15, -8, mat.block("vault", { facing: "south" }));
}

function roomLamps(k: Kit): void {
  const { m, mat, set } = k;
  // None at (4, -8) and (8, -4): the flight lands there.
  for (const [x, z] of [
    [-4, -8],
    [-4, 8],
    [-8, -4],
    [-8, 4],
    [4, 8],
    [8, 4],
  ] as const) {
    set(x, -16, z, mat.block("polished_tuff_wall"));
    set(x, -15, z, m.lamp);
  }
  for (const x of [-5, 5]) for (const z of [-5, 5]) k.pendant(x, -3, z, 7);
  k.pendant(8, -3, 0, 4);
}

export const tip: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  spire(k);
  roomShell(k);
  glassFloor(k);
  faceWalls(k);
  cornerLights(k);
  descent(k);
  balcony(k);
  treasure(k);
  canopy(k);
  roomLamps(k);
  name(k, [
    ["throne", 0, -16, 0],
    ["add", -6, -16, 2],
    ["add", -5, -16, -5],
    ["add", 5, -16, 5],
    ["add", 4, -16, -4],
  ]);
};
