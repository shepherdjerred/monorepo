/** The crown's four outer faces: two plain, the porthole and the chapel. */
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { FACES, onFace, type Kit } from "./kit.ts";
import { crownStairs } from "./crown-towers.ts";

/** Mullions and a transom, so a great window is not one flat sheet. */
function tracery(
  k: Kit,
  face: Dir,
  shape: { us: readonly number[]; y0: number; y1: number; d: number },
): void {
  const { us, y0, y1, d } = shape;
  for (const u of us) {
    const [x, z] = onFace(face, u, d);
    k.box([x, x, y0 + Math.abs(u), y1, z, z], k.m.frame);
  }
}

/** The side windows: seven wide, lit from lanterns in the inner jambs. */
function greatWindow(k: Kit, face: Dir, y1: number): void {
  const y0 = -15;
  k.lancet(
    face,
    { u: 0, y0, y1, hw: 3 },
    { outer: 17, inner: 16, frame: k.m.pale },
  );
  tracery(k, face, { us: [-1, 1], y0, y1, d: 16 });
}

/**
 * The shared mark of every Skylands building: one round copper porthole, here
 * over the front window.
 */
function porthole(k: Kit, face: Dir, y: number): void {
  const at = (d: number, r: number): Material | null => {
    if (r <= 1.5) return d === 18 ? k.m.glassFull : k.air;
    if (d < 20) return k.m.crown;
    return r <= 2.3 ? "waxed_cut_copper" : null;
  };
  k.each([-3, 3, -3, 3, 16, 20], (u, v, d) => {
    const block = at(d, Math.hypot(u, v));
    if (block === null) return;
    const [x, z] = onFace(face, u, d);
    k.set(x, y + v, z, block);
  });
}

/** How wide the chapel bay stands at a height; it tapers to a corbel. */
function bayHalfWidth(y: number): number {
  return y >= -17 ? 4 : 4 + Math.ceil((y + 17) * 0.8);
}

/** How far out the bay stands at a height. */
function bayReach(y: number): number {
  return y >= -17 ? 21 : 21 + y + 17;
}

/** The bay itself, a box on a corbel between the two buttresses. */
function bay(k: Kit): void {
  const { m } = k;
  k.solid(
    [-4, 4, -22, 0, -21, -16],
    (x, y, z) => Math.abs(x) <= bayHalfWidth(y) && -z <= bayReach(y),
    { material: m.crown, stairs: crownStairs, centre: [0, -10] },
  );
  k.box([-3, 3, -16, -4, -20, -15], k.air);
  k.box([-3, 3, -17, -17, -20, -16], "deepslate_tiles");
  k.box([-4, 4, -17, -17, -21, -21], m.pale);
}

/**
 * The chapel: a bay on the back with the tallest window of the keep. The stair
 * from the gate comes down facing it.
 */
function chapel(k: Kit): void {
  const { m, mat, set } = k;
  bay(k);
  const shape = { u: 0, y0: -15, y1: -5, hw: 3 };
  k.lancet("back", shape, { outer: 21, inner: 21, proud: true, frame: m.pale });
  tracery(k, "back", { us: [-1, 1], y0: -15, y1: -5, d: 21 });
  for (const x of [-3, -2, 2, 3]) set(x, -9, -21, m.frame);
  // Side lights, and lamps that make the window glow from outside.
  for (const x of [-4, 4]) {
    k.box([x, x, -13, -7, -19, -18], m.glass);
    k.box([x, x, -14, -14, -19, -18], m.frame);
  }
  for (const x of [-3, 3]) {
    k.box([x, x, -16, -15, -20, -20], m.frame);
    set(x, -14, -20, "sea_lantern");
    set(x, -13, -20, mat.block("white_candle", { candles: "3", lit: "true" }));
  }
  for (const x of [-2, 2]) set(x, -4, -19, "sea_lantern");
  // The altar: a small keep, hung the right way for the people who lived here.
  k.box([-1, 1, -16, -16, -19, -19], m.dark);
  set(0, -15, -19, mat.block("chiseled_tuff_bricks"));
  for (const x of [-1, 1])
    set(x, -15, -19, mat.block("white_candle", { candles: "4", lit: "true" }));
}

export function windowFaces(k: Kit): void {
  const { m } = k;
  for (const face of FACES) {
    for (const u of [-10, 10])
      k.lancet(face, { u, y0: -12, y1: -7, hw: 0 }, { outer: 17, inner: 16 });
    if (face !== "back") greatWindow(k, face, face === "front" ? -10 : -5);
    // The chapel has no inner jambs: the stair lands there and turns aside.
    for (const u of face === "back" ? [-8, 8] : [-4, 4, -8, 8]) {
      const [x, z] = onFace(face, u, 15);
      k.box([x, x, -16, -2, z, z], m.frame);
      if (Math.abs(u) === 4) k.set(x, -11, z, "sea_lantern");
    }
  }
  porthole(k, "front", -5);
  chapel(k);
}
