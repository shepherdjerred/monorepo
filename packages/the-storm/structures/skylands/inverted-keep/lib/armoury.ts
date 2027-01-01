import {
  cornerSlits,
  FACES,
  kit,
  middleFloor,
  middleShell,
  oct,
  onFace,
  type Kit,
  type Part,
} from "./kit.ts";
import { spiral, stairRail } from "./stair.ts";

/** Outer face of a turret: domed top, straight body, flared foot. */
function turretRadius(y: number): number {
  if (y > -10) return 1.2 + (-7 - y) * 1.1;
  return y < -15 ? 4.5 : 3.6;
}

/** A turret hung on the middle of a face, open to the room as an alcove. */
function turret(k: Kit, face: (typeof FACES)[number], roof: number): void {
  const { m } = k;
  const [cx, cz] = onFace(face, 0, 17);
  const dist = (x: number, z: number) => Math.hypot(x - cx, z - cz);
  const b = (y0: number, y1: number) =>
    [cx - 5, cx + 5, y0, y1, cz - 5, cz + 5] as const;
  k.solid(
    b(-19, -7),
    (x, y, z) => dist(x, z) <= turretRadius(y) && oct(x, z) > 13,
    { material: m.tuff, stairs: "tuff_brick_stairs", centre: [cx, cz] },
  );
  // The neck joins it to the room, on a corbel that dies into the wall.
  for (let d = 11; d <= 14; d += 1) {
    for (let u = -2; u <= 2; u += 1) {
      const [x, z] = onFace(face, u, d);
      k.box([x, x, -17, -10, z, z], Math.abs(u) === 2 ? m.frame : m.tuff);
    }
  }
  k.each(b(-22, -16), (x, y, z) => {
    const d = dist(x, z);
    if (d <= 3.6 || d > 4.5 || oct(x, z) <= 13) return;
    if (y === -18) k.set(x, y, z, m.pale);
    if (y < -19) {
      const a = Math.round((Math.atan2(z - cz, x - cx) / Math.PI) * 4 + 8);
      if (a % 2 === 0) k.set(x, y, z, m.pale);
      else k.set(x, y, z, k.air);
    }
  });
  k.solid(
    b(-20 - roof, -20),
    (x, y, z) =>
      dist(x, z) <= Math.max(0.5, 3.8 * ((roof + 20 + y) / roof) ** 0.9),
    { material: m.roof, stairs: "deepslate_tile_stairs", centre: [cx, cz] },
  );
  k.set(cx, -21 - roof, cz, m.pale);
  k.set(cx, -22 - roof, cz, m.chain);
  k.set(cx, -23 - roof, cz, m.lampHung);
  k.each(b(-17, -10), (x, y, z) => {
    if (dist(x, z) > 2.5) return;
    if (y === -17) k.set(x, y, z, m.floor);
    else if (y <= -11 || dist(x, z) < 1.5) k.set(x, y, z, k.air);
  });
  for (let d = 11; d <= 15; d += 1) {
    for (let u = -1; u <= 1; u += 1) {
      const [x, z] = onFace(face, u, d);
      k.set(x, -17, z, m.floor);
      k.box([x, x, -16, u === 0 ? -12 : -13, z, z], k.air);
    }
  }
  for (const u of [-3, 0, 3]) {
    const [x, z] = onFace(face, u, u === 0 ? 20 : 17);
    k.box([x, x, -15, -12, z, z], m.bars);
    k.set(x, -11, z, m.pale);
    k.set(x, -16, z, m.pale);
  }
  k.pendant(cx, -10, cz, 1);
}

/** Sparring floor: clear ring below, archers' walk above, turrets at the corners. */
export const armoury: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  const { m, mat, set } = k;
  middleShell(k);
  middleFloor(k);
  // Archers' walk and bridge.
  k.each([-10, 10, -9, -9, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    if (d >= 9 || (Math.abs(x) <= 1 && z >= 3))
      set(x, y, z, d === 9 || Math.abs(x) === 1 ? m.frame : m.floor);
  });
  k.each([-9, 9, -8, -8, -9, 9], (x, y, z) => {
    if (oct(x, z) === 9 && !(z === 9 && Math.abs(x) <= 1)) set(x, y, z, m.bars);
  });
  for (const x of [-2, 2])
    for (let z = 4; z <= 8; z += 1) {
      set(
        x,
        -9,
        z,
        k.stair("polished_tuff_stairs", x < 0 ? "right" : "left", "top"),
      );
      set(x, -8, z, m.bars);
    }
  spiral(k, -8, true);
  spiral(k, -16, true);
  stairRail(k, -16);
  for (const face of FACES) {
    for (const u of [-5, -2, 2, 5]) {
      // Slits at walk height outside, racks below inside.
      const [x, z] = onFace(face, u, 12);
      const [ix, iz] = onFace(face, u, 11);
      k.box([x, x, -7, -5, z, z], k.air);
      k.box([ix, ix, -7, -5, iz, iz], m.bars);
      set(x, -8, z, m.pale);
      set(x, -4, z, m.pale);
    }
    for (const u of [-4, 4]) {
      const [x, z] = onFace(face, u, 13);
      k.box([x, x, -15, -2, z, z], m.frame);
      set(x, -12, z, m.pale);
    }
    for (const u of [-3, 3]) {
      const [x, z] = onFace(face, u, 5);
      k.pendant(x, -3, z, 5);
      const [lx, lz] = onFace(face, u, 9);
      k.pendant(lx, -10, lz, 1);
    }
  }
  turret(k, "right", 11);
  turret(k, "back", 8);
  turret(k, "left", 15);
  k.lancet(
    "front",
    { u: 0, y0: -14, y1: -9, hw: 2 },
    { outer: 12, inner: 11, proud: true },
  );
  cornerSlits(k, [-14, -11], { filling: m.bars, jamb: m.frame });
  cornerSlits(k, [-7, -4], { filling: m.bars, jamb: m.pale });
  // Benches against the walls: work on the left and right, stores at the back.
  set(10, -16, 4, mat.block("smithing_table"));
  set(10, -16, 3, mat.block("grindstone", { face: "floor", facing: "west" }));
  set(10, -16, -3, mat.block("blast_furnace", { facing: "west" }));
  set(-10, -16, 4, mat.block("fletching_table"));
  set(-10, -16, -3, mat.block("target"));
  set(-10, -15, -3, mat.block("target"));
  set(-10, -16, 3, mat.block("barrel", { facing: "up" }));
  set(-3, -16, -10, mat.block("chest", { facing: "south" }));
  set(3, -16, -10, mat.block("barrel", { facing: "up" }));
  set(3, -15, -10, mat.block("barrel", { facing: "south" }));
};
