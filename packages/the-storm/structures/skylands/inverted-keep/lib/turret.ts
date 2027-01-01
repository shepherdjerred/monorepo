/** The armoury's three turrets: one watches, one shoots, one rings. */
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { oct, onFace, type Kit } from "./kit.ts";

/** Outer face of a turret: domed top, straight body, flared foot. */
function turretRadius(y: number): number {
  if (y > -10) return 1.2 + (-7 - y) * 1.1;
  return y < -15 ? 4.5 : 3.6;
}

/** A turret hung on the middle of a face, open to the room as an alcove. */
function turret(k: Kit, face: Dir, roof: number): void {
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
  // One plain course, or the dome would look like a flight of steps.
  k.each(b(-8, -8), (x, y, z) => {
    if (dist(x, z) <= turretRadius(y) && oct(x, z) > 13) k.set(x, y, z, m.tuff);
  });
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
    if (y === -18) k.set(x, y, z, m.frame);
    if (y < -19) {
      const a = Math.round((Math.atan2(z - cz, x - cx) / Math.PI) * 4 + 8);
      if (a % 2 === 0) k.set(x, y, z, m.frame);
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
    k.set(x, -11, z, m.frame);
    k.set(x, -16, z, m.frame);
  }
  k.pendant(cx, -10, cz, 1);
}

/** Writes into a turret: u across it, `d` out from its own axis. */
function turretPen(k: Kit, face: Dir) {
  return (u: number, y: number, d: number, id: string) => {
    const [x, z] = onFace(face, u, 17 + d);
    k.set(x, y, z, k.mat.block(id));
  };
}

/** Right: a heavy crossbow on its stand, aimed through the slit. */
function crossbowPost(k: Kit): void {
  const put = turretPen(k, "right");
  put(0, -16, 1, "dark_oak_fence");
  put(0, -15, 1, "dark_oak_planks");
  put(0, -15, 2, "lightning_rod[facing=east]");
  for (const u of [-1, 1]) put(u, -15, 1, "dark_oak_fence");
  put(-2, -16, 0, "fletching_table");
  put(2, -16, 0, "barrel[facing=up]");
  put(2, -15, 0, "lantern");
}

/** Back: the alarm bell and its brazier. */
function alarmPost(k: Kit): void {
  const put = turretPen(k, "back");
  put(0, -16, 1, "bell[attachment=floor,facing=north]");
  put(-2, -16, 0, "soul_campfire");
  put(2, -16, 0, "barrel[facing=up]");
  put(2, -15, 0, "barrel[facing=up]");
}

/** Left: the watch keeps its charts and a stool here. */
function watchPost(k: Kit): void {
  const put = turretPen(k, "left");
  put(0, -16, 2, "cartography_table");
  put(-1, -16, 1, "dark_oak_stairs[facing=north,half=bottom]");
  put(2, -16, 0, "chest[facing=north]");
  put(-2, -16, 0, "bookshelf");
  put(-2, -15, 0, "lantern");
}

export function turrets(k: Kit): void {
  turret(k, "right", 11);
  turret(k, "back", 8);
  turret(k, "left", 15);
  crossbowPost(k);
  alarmPost(k);
  watchPost(k);
}
