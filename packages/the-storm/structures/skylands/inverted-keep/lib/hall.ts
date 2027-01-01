import {
  cornerSlits,
  FACES,
  kit,
  middleFloor,
  middleShell,
  oct,
  onFace,
  square,
  type Kit,
  type Part,
} from "./kit.ts";
import { spiral, stairRail } from "./stair.ts";

function transom(k: Kit, face: (typeof FACES)[number], y: number): void {
  for (const u of [-2, -1, 1, 2]) {
    const [x, z] = onFace(face, u, 11);
    k.set(x, y, z, k.m.frame);
  }
}

function windows(k: Kit): void {
  const { m, set } = k;
  for (const face of FACES) {
    k.lancet(
      face,
      { u: 0, y0: -14, y1: -4, hw: 2 },
      { outer: 12, inner: 11, proud: true },
    );
    for (const u of [-5, 5])
      k.lancet(
        face,
        { u: u, y0: -13, y1: -4, hw: 0 },
        { outer: 12, inner: 11 },
      );
    // A mullion splits the great window.
    for (let y = -13; y <= -4; y += 1) {
      const [x, z] = onFace(face, 0, 11);
      if (y % 4 === 0 && y > -12) transom(k, face, y);
      set(x, y, z, m.frame);
    }
  }
  cornerSlits(k, [-13, -4], { filling: m.glass, jamb: m.pale });
}

/** Gallery round the front half, with its bridge to the stair. */
function gallery(k: Kit): void {
  const { m, mat, set } = k;
  k.each([-10, 10, -9, -9, -4, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    const onWalk = z >= 2 && d >= 8;
    const onBridge = Math.abs(x) <= 1 && z >= 3;
    const onLanding = square(x, z) <= 3;
    if (onWalk || onBridge || onLanding)
      set(x, y, z, d === 8 || Math.abs(x) === 1 ? m.frame : m.floor);
  });
  const rail = mat.block("polished_deepslate_wall");
  k.each([-10, 10, -8, -8, -3, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d === 8 && z >= 2 && Math.abs(x) > 1) set(x, y, z, rail);
  });
}

/** Bridge rails with a lamp each side, and the posts under the gallery. */
function bridgeRails(k: Kit): void {
  const { m, set } = k;
  for (const z of [4, 5, 6, 7])
    for (const x of [-2, 2]) {
      set(
        x,
        -9,
        z,
        k.stair("polished_tuff_stairs", x < 0 ? "right" : "left", "top"),
      );
      set(x, -8, z, z === 5 ? m.frame : m.bars);
      if (z === 5) set(x, -7, z, m.lamp);
    }
  for (const x of [-8, 8]) {
    for (const z of [2, 6]) {
      k.box([x, x, -16, -10, z, z], m.frame);
      set(x, -13, z, m.pale);
      set(x, -7, z, m.lamp);
    }
  }
}

/** The stair ends here, half way down the room. */
function landing(k: Kit): void {
  const { m, set } = k;
  spiral(k, -8, true);
  // Under the landing the newel ends in a pendant.
  k.solid(
    [-2, 2, -12, -10, -2, 2],
    (x, y, z) => Math.max(Math.abs(x), Math.abs(z)) <= 12 + y,
    { material: m.dark, stairs: "polished_blackstone_brick_stairs" },
  );
  k.pendant(0, -13, 0, 1);
  k.each([-3, 3, -8, -8, -3, 3], (x, y, z) => {
    if (
      Math.max(Math.abs(x), Math.abs(z)) === 3 &&
      !(z === 3 && Math.abs(x) <= 1)
    )
      set(x, y, z, m.bars);
  });
}

/** One step of a side flight, with the masonry that carries it. */
function flightStep(k: Kit, x: number, i: number): void {
  const z = 1 - i;
  const y = -9 - i;
  k.set(x, y, z, k.stair("polished_tuff_stairs", "front", "bottom"));
  if (y <= -16) return;
  const under = Math.abs(x) === 8 ? k.m.frame : k.m.deep;
  k.box([x, x, Math.max(-16, y - 2), y - 1, z, z], under);
}

/** Side flights, three wide, down toward the throne. */
function sideFlights(k: Kit): void {
  for (let i = 0; i < 8; i += 1)
    for (const x of [-10, -9, -8, 8, 9, 10]) flightStep(k, x, i);
}

/** Throne on a low dais under the back window. */
function throne(k: Kit): void {
  const { m, mat, set } = k;
  for (let x = -3; x <= 3; x += 1) {
    set(
      x,
      -16,
      -7,
      k.stair("polished_blackstone_brick_stairs", "back", "bottom"),
    );
    for (const z of [-8, -9, -10]) set(x, -16, z, m.dark);
  }
  set(0, -15, -9, k.stair("polished_blackstone_stairs", "back", "bottom"));
  k.box([0, 0, -15, -13, -10, -10], m.pale);
  for (const x of [-1, 1]) {
    set(x, -15, -9, mat.block("polished_blackstone_brick_wall"));
    k.box([x, x, -15, -14, -10, -10], m.dark);
  }
  for (const x of [-3, 3]) {
    k.box([x, x, -15, -14, -10, -10], m.frame);
    set(x, -13, -10, m.lamp);
  }
}

/** The hall as it was: a table and its benches on the ceiling. */
function ceilingTable(k: Kit, s: number): void {
  const { mat, set } = k;
  for (let z = -5; z <= 5; z += 1) {
    set(s * 6, -4, z, mat.block("dark_oak_slab", { type: "bottom" }));
    if (Math.abs(z) % 5 === 0) set(s * 6, -3, z, mat.block("dark_oak_fence"));
    else set(s * 6, -3, z, k.air);
    if (z % 2 !== 0) {
      set(
        s * 7,
        -3,
        z,
        k.stair("dark_oak_stairs", s > 0 ? "right" : "left", "top"),
      );
      set(
        s * 5,
        -3,
        z,
        k.stair("dark_oak_stairs", s > 0 ? "left" : "right", "top"),
      );
    }
  }
}

function hallLamps(k: Kit, s: number): void {
  const { m, mat, set } = k;
  k.pendant(s * 5, -3, 0, 7);
  k.pendant(s * 4, -3, -8, 6);
  k.pendant(s * 9, -10, 3, 1);
  k.pendant(s * 4, -10, 9, 1);
  for (const z of [-5, 5]) set(s * 7, -16, z, mat.block("polished_tuff_wall"));
  for (const z of [-5, 5]) set(s * 7, -15, z, m.lamp);
}

function onBalcony(x: number, z: number): boolean {
  return Math.hypot(x, (z - 12) * 1.1) <= 4.6 && z >= 13;
}

/** Balcony at bridge level, over the void. */
function balcony(k: Kit): void {
  const { m, mat, set } = k;
  k.solid(
    [-5, 5, -13, -9, 13, 17],
    (x, y, z) =>
      Math.hypot(x, (z - 12) * 1.1) <= 4.6 + (y + 9) * 0.95 && z >= 13,
    { material: m.deep, stairs: "deepslate_brick_stairs", centre: [0, 12] },
  );
  k.each([-5, 5, -9, -8, 13, 17], (x, y, z) => {
    if (!onBalcony(x, z)) return;
    const rim = !onBalcony(x + Math.sign(x), z) || !onBalcony(x, z + 1);
    if (y === -9) set(x, y, z, rim ? m.pale : m.floor);
    else if (rim) set(x, y, z, mat.block("polished_deepslate_wall"));
    else set(x, y, z, k.air);
  });
  k.box([-1, 1, -8, -5, 11, 13], k.air);
  k.box([-2, 2, -9, -9, 11, 13], m.frame);
  for (const x of [-2, 2]) {
    k.box([x, x, -8, -4, 11, 13], m.pale);
    set(x, -7, 14, m.lamp);
    set(x, -8, 14, m.frame);
  }
  k.box([-2, 2, -4, -4, 11, 13], m.pale);
}

/**
 * The feasting hall. The stair stops at a bridge half way down; two flights on
 * the side walls lead to the floor. Its old furniture still sits on the ceiling.
 */
export const hall: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  middleShell(k);
  middleFloor(k);
  windows(k);
  gallery(k);
  bridgeRails(k);
  landing(k);
  sideFlights(k);
  throne(k);
  for (const s of [-1, 1]) {
    ceilingTable(k, s);
    hallLamps(k, s);
  }
  balcony(k);
  k.box([-2, 2, -17, -17, -2, 2], k.air);
  stairRail(k, -16);
};
