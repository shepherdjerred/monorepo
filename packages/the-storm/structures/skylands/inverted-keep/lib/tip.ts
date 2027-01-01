import { FACES, kit, onFace, square, type Kit, type Part } from "./kit.ts";
import { spiral } from "./stair.ts";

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
      set(
        x,
        y,
        z,
        offCardinal === 0 ? m.pale : ring || a === b ? m.frame : m.black,
      );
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
    else if (a % 2 === 0) set(x, y, z, y === -19 ? m.frame : m.pale);
  });
}

/** Floor: a glass eye over the void, pale spokes, dark field. */
function glassFloor(k: Kit): void {
  const { m, set } = k;
  k.each([-9, 9, -17, -17, -9, 9], (x, y, z) => {
    const d = rd(x, z);
    if (d > 9.6) return;
    const spoke =
      Math.min(Math.abs(x), Math.abs(z)) === 0 || Math.abs(x) === Math.abs(z);
    set(
      x,
      y,
      z,
      d <= 4.4
        ? Math.abs(x) === Math.abs(z) && d > 1
          ? m.frame
          : "light_blue_stained_glass"
        : d <= 5.4
          ? m.pale
          : d <= 7.5
            ? spoke
              ? m.pale
              : "waxed_oxidized_copper_grate"
            : "deepslate_tiles",
    );
  });
}

/** A pointed opening over the void, with its pale surround. */
function faceOpening(k: Kit, face: (typeof FACES)[number]): void {
  // The bridge meets the front wall, so that opening stays below it.
  const spring = face === "front" ? -13 : -9;
  const halfWidth = (y: number) => (y <= spring ? 2 : spring + 2 - y);
  k.each([-3, 3, -16, spring + 3, 9, 12], (u, y, d) => {
    const [x, z] = onFace(face, u, d);
    if (rd(x, z) <= 9.6) return;
    if (Math.abs(u) <= halfWidth(y)) k.set(x, y, z, k.air);
    else if (d === 11) k.set(x, y, z, k.m.pale);
  });
}

/** Ribs between the openings, and the openings themselves. */
function faceWalls(k: Kit): void {
  const { m, set } = k;
  for (const face of FACES) {
    faceOpening(k, face);
    for (const u of [-5, 5]) {
      const [x, z] = onFace(face, u, 11);
      k.box([x, x, -15, -2, z, z], m.frame);
      set(x, -7, z, m.pale);
    }
    if (face === "front")
      k.lancet(face, { u: 0, y0: -8, y1: -4, hw: 1 }, { outer: 11, inner: 10 });
    // Bars guard the flight where it crosses the right-hand opening.
    if (face === "right") {
      for (let u = -2; u <= 2; u += 1) {
        const [x, z] = onFace(face, u, 10);
        k.box([x, x, -14, -10, z, z], m.bars);
      }
    }
  }
}

function cornerOpenings(k: Kit): void {
  const { set } = k;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      k.each([6, 9, -16, -11, 6, 9], (a, y, b) => {
        if (rd(a, b) > 9.6 && Math.abs(a - b) <= (y === -11 ? 0 : 1))
          set(a * sx, y, b * sz, k.air);
      });
    }
}

/** Low walls on the big openings; the back one leads to the balcony. */
function lowWalls(k: Kit): void {
  const { mat, set } = k;
  for (const face of FACES) {
    if (face === "back") continue;
    for (let u = -2; u <= 2; u += 1) {
      const [x, z] = onFace(face, u, 11);
      set(x, -16, z, mat.block("polished_blackstone_brick_wall"));
    }
  }
}

/** Bridge from the landing to the wall, then a broad flight round the room. */
function descent(k: Kit): void {
  const { m, mat, set } = k;
  spiral(k, -8, true);
  k.each([-3, 3, -9, -9, -3, 3], (x, y, z) => {
    set(x, y, z, square(x, z) === 3 ? m.frame : m.floor);
    if (square(x, z) === 3 && !(z === 3 && Math.abs(x) <= 1))
      set(x, -8, z, m.bars);
  });
  k.solid([-2, 2, -11, -10, -2, 2], (x, y, z) => square(x, z) <= 12 + y, {
    material: m.dark,
    stairs: "polished_blackstone_brick_stairs",
  });
  k.pendant(0, -12, 0, 1);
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
    if (Math.abs(x) === 2 && z <= 7) set(x, -8, z, m.bars);
  });
  // Flight: starts beside the bridge on the right and sinks clockwise.
  const sweep = 150;
  k.each([-10, 10, 0, 0, -10, 10], (x, _y, z) => {
    const d = rd(x, z);
    if (d > 9.6 || d <= 7.4) return;
    const angle = (Math.atan2(x, z) * 180) / Math.PI;
    const start = 12;
    if (angle < start || angle > start + sweep || Math.abs(x) < 2) return;
    const step = Math.min(15, Math.floor(((angle - start) / sweep) * 16));
    const top = -8 - (step + 1) * 0.5 + 0.5;
    const cell = Math.ceil(top) - 1;
    const half = Number.isInteger(top) ? "top" : "bottom";
    set(x, cell, z, mat.block("polished_tuff_slab", { type: half }));
    if (cell - 1 >= -16) set(x, cell - 1, z, m.black);
    for (let y = cell + 1; y <= cell + 3; y += 1)
      if (d <= 9.6) set(x, y, z, k.air);
  });
}

/** Balcony behind the treasure: the way out after the fight. */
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
}

export const tip: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  spire(k);
  roomShell(k);
  glassFloor(k);
  faceWalls(k);
  cornerOpenings(k);
  lowWalls(k);
  descent(k);
  balcony(k);
  treasure(k);
  roomLamps(k);
};
