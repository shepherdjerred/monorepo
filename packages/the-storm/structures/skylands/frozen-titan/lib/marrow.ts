/** The way up inside the front leg, in both poses. */
import type { Forge, Limb, Point } from "./form.ts";
import { chamber, dig, plateFloor, rungs } from "./cut.ts";
import { DEEP_ICE, ICE, steel, TRIM } from "./plate.ts";

const X = -11;

/** The camp in the boot, and the crack in the toe cap that lets you in. */
export function boots(f: Forge, z: number): void {
  const [back, front] = [z - 7, z + 9];
  dig(f, [X - 3, X + 3], [0, 4], [back, front]);
  f.box([X - 3, X + 3], [-1, -1], [back, front], "spruce_planks");
  for (let i = back; i <= front; i += 4) {
    f.box([X - 3, X + 3], [5, 5], [i, i], "stripped_spruce_wood");
    f.box([X - 3, X - 3], [0, 4], [i, i], "stripped_spruce_wood");
    f.box([X + 3, X + 3], [0, 4], [i, i], "stripped_spruce_wood");
  }
  // The crack: wider at the foot, and ragged with ice.
  for (let d = front; d <= z + 13; d += 1) {
    f.box([X - 2, X + 2], [0, 4], [d, d], DEEP_ICE);
    f.hollow([X - 1, X + 1], [0, 2], [d, d]);
    f.hollow([X, X + (d % 2)], [3, 3], [d, d]);
    f.box([X - 1, X + 1], [-1, -1], [d, d], "snow_block");
  }
  const put = (x: number, y: number, dz: number, what: string) => {
    f.set([x, y, z + dz], what);
  };
  put(X + 2, 0, 4, "gray_bed[part=head,facing=north]");
  put(X + 2, 0, 5, "gray_bed[part=foot,facing=north]");
  put(X + 2, 0, 2, "barrel[facing=up]");
  put(X + 2, 1, 2, "lantern");
  put(X - 2, 0, 6, "crafting_table");
  put(X - 2, 0, 7, "barrel[facing=up]");
  put(X - 2, 1, 7, "lantern");
  put(X - 2, 0, 0, "spruce_stairs[facing=west,half=bottom]");
  put(X + 1, 0, -6, "chest[facing=west]");
  put(X + 2, 0, -5, "barrel[facing=up]");
  put(X + 2, 1, -5, "lantern");
}

/** A narrow chamber in the muscle, with iron tendons in the corners. */
function muscle(f: Forge, [x, y, z]: Point, tall: number, deep: number): void {
  dig(f, [x - 2, x + 2], [y, y + tall - 1], [z, z + deep]);
  plateFloor(f, [x - 2, x + 2], y - 1, [z, z + deep]);
  for (const dx of [-2, 2])
    f.box([x + dx, x + dx], [y, y + tall - 1], [z + 2, z + 2], "iron_chain");
  f.set([x - 2, y, z + deep - 1], "soul_lantern");
}

/** The knee: a round room about a great axle with toothed wheels. */
function kneeRoom(f: Forge, [x, y, z]: Point): void {
  const shape: Limb = {
    from: [x, y, z],
    to: [x, y + 6, z],
    size: () => [5.6, 5.6],
    power: 2,
  };
  chamber(f, shape, {
    wall: (at) => steel(f, at),
    floor: (cx, cz) => {
      const r = Math.round(Math.hypot(cx - x, cz - z));
      return r % 2 === 0 ? TRIM : "polished_deepslate";
    },
    ceiling: () => "deepslate_tiles",
  });
  const turn: Limb = {
    from: [x - 7, y + 5, z],
    to: [x + 7, y + 5, z],
    size: (s) => {
      const wheel = Math.abs(Math.abs(s - 7) - 3) < 0.6;
      return wheel ? [2.9, 2.9] : [1.3, 1.3];
    },
    power: 2,
  };
  f.cast(turn, ({ edge }) => (edge > 0.75 ? "waxed_copper_block" : TRIM));
  for (const side of [-1, 1]) {
    f.set([x + side * 4, y, z + 3], "waxed_copper_bulb[lit=true]");
    f.set([x + side * 4, y, z - 3], "waxed_copper_bulb[lit=true]");
  }
  f.set([x + 4, y, z], "lever[face=floor,facing=north,powered=false]");
}

/** Floor of the belly: it belongs to the hips, because the way in differs. */
function bellyFloor(f: Forge, y: number): void {
  for (let cx = -9; cx <= 9; cx += 1)
    for (let cz = -8; cz <= 7; cz += 1) {
      const grate = cx % 3 === 0 || cz % 4 === 0;
      f.set([cx, y, cz], grate ? "polished_blackstone" : "waxed_copper_grate");
      f.set([cx, y - 1, cz], "sea_lantern");
    }
  // The foot of the spine, behind the belly.
  f.box([-3, 3], [y, y], [-11, -9], "bone_block");
}

/** Up the standing leg: boot, shin, knee, thigh, belly (feet y 30). */
export function standWay(f: Forge): void {
  muscle(f, [X, 7, 3], 5, 5);
  rungs(f, [X, 0, 3], 7, "south");
  kneeRoom(f, [-10, 13, 5]);
  rungs(f, [X + 1, 7, 8], 13, "north");
  muscle(f, [-8, 21, 0], 7, 5);
  rungs(f, [-8, 13, 1], 21, "south");
  bellyFloor(f, 29);
  rungs(f, [-7, 21, 5], 30, "north");
}

/** Up the kneeling leg: boot, shin, knee, along the thigh, belly (y 17). */
export function kneeWay(f: Forge): void {
  muscle(f, [X, 7, 9], 5, 6);
  rungs(f, [X, 0, 9], 7, "south");
  kneeRoom(f, [-10, 13, 15]);
  rungs(f, [X + 1, 7, 15], 13, "north");
  bellyFloor(f, 16);
  dig(f, [-9, -6], [14, 17], [4, 10]);
  f.box([-9, -6], [13, 13], [4, 10], "polished_deepslate");
  f.box(
    [-9, -6],
    [13, 13],
    [11, 11],
    `${TRIM}_stairs[facing=north,half=bottom]`,
  );
  f.hollow([-9, -6], [14, 17], [11, 11]);
  for (const z of [5, 8]) {
    f.box([-10, -10], [14, 17], [z, z], ICE);
    f.set([-9, 14, z], "iron_chain");
    f.set([-9, 15, z], "iron_chain");
    f.set([-9, 16, z], "iron_chain");
    f.set([-9, 17, z], "iron_chain");
  }
  f.set([-7, 18, 7], "sea_lantern");
  for (let i = 0; i < 3; i += 1) {
    const z = 3 - i;
    f.hollow([-8, -6], [14 + i, 16], [z, z]);
    f.box([-8, -6], [13, 13 + i], [z, z], "polished_deepslate");
    f.box(
      [-8, -6],
      [14 + i, 14 + i],
      [z, z],
      `${TRIM}_stairs[facing=north,half=bottom]`,
    );
  }
}
