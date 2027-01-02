/** The way up inside the front leg, in both poses. */
import type { Forge, Limb, Point } from "./form.ts";
import { chamber, dig } from "./cut.ts";
import { DEEP_ICE, ICE, steel, TRIM } from "./plate.ts";
import { HATCH } from "./poses.ts";
import { boneStair, type Make } from "./stairs.ts";

const X = -11;

const BONE: Make = {
  tread: "polished_deepslate_stairs",
  stone: "polished_deepslate",
  tall: 4,
};
const RAIL = "polished_deepslate_wall";

/** The camp in the boot, and the crack in the toe cap that lets you in. The
 * stair up the shin stands in the heel: its well starts at `well`. */
export function boots(f: Forge, z: number, well: number): void {
  const [back, front] = [z - 7, z + 9];
  dig(f, [X - 3, X + 3], [0, 4], [back, front]);
  f.box([X - 3, X + 3], [-1, -1], [back, front], "spruce_planks");
  for (let i = back; i <= front; i += 4) {
    if (i >= well && i <= well + 6) continue;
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
  put(X + 2, 0, 6, "barrel[facing=up]");
  put(X + 2, 1, 6, "lantern");
  put(X - 2, 0, 6, "crafting_table");
  put(X - 2, 0, 7, "barrel[facing=up]");
  put(X - 2, 1, 7, "lantern");
  put(X - 2, 0, 5, "spruce_stairs[facing=west,half=bottom]");
  put(X + 1, 0, -6, "chest[facing=west]");
  put(X + 2, 0, -5, "barrel[facing=up]");
  put(X + 2, 1, -5, "lantern");
  f.spots(["start", X, 0, z + 5]);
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
  // The great wheel of the joint, set in the wall behind the kneecap.
  const wheel: Limb = {
    from: [x, y + 3, z + 5],
    to: [x, y + 3, z + 6],
    size: () => [2.9, 2.9],
    power: 2,
  };
  f.cast(wheel, ({ edge }) => (edge > 0.7 ? "waxed_copper_block" : TRIM));
  f.set([x, y + 3, z + 5], "waxed_copper_bulb[lit=true]");
  for (const [dx, dz] of [
    [-3, 2],
    [-3, -2],
    [2, 3],
  ] as const)
    f.set([x + dx, y + 7, z + dz], "waxed_copper_bulb[lit=true]");
  f.set([x + 4, y, z + 2], "lever[face=floor,facing=north,powered=false]");
}

/** Up the shin, from the boot to the knee (feet y 13). The well comes out
 * beside the west wall, with a rail round the rest of the hole. */
function shin(f: Forge, z: number): void {
  boneStair(f, BONE, { at: [X - 3, 0, z], from: "southeast", flights: 5 });
  f.box([X + 2, X + 3], [12, 12], [z + 2, z + 2], TRIM);
  // The first tread stays open to the camp, so that one sees the way up.
  f.box([X - 3, X], [0, 2], [z + 6, z + 6], "polished_deepslate");
  f.box([X - 3, X - 2], [3, 4], [z + 6, z + 6], "polished_deepslate");
  f.box([X - 1, X - 1], [3, 3], [z + 6, z + 6], "polished_deepslate");
  for (const dz of [3, 6])
    f.box([X - 1, X + 3], [13, 13], [z + dz, z + dz], RAIL);
  f.box([X + 4, X + 4], [13, 13], [z + 3, z + 6], RAIL);
}

/** Ice falls in the round room of the knee. Call it when the stairs are in. */
function kneeIce(f: Forge, z: number): void {
  f.icy(
    [X + 2, 13, z + 2],
    [
      [X - 2, 13, z + 1],
      [X, 13, z + 2],
      [X + 5, 13, z + 1],
      [X + 6, 13, z + 3],
    ],
  );
}

/** Floor of the belly: it belongs to the hips, because the way in differs. */
function bellyFloor(f: Forge, y: number): void {
  for (let cx = -9; cx <= 9; cx += 1)
    for (let cz = -8; cz <= 7; cz += 1) {
      const grate = cx % 3 === 0 || cz % 4 === 0;
      f.set([cx, y, cz], grate ? "polished_blackstone" : "waxed_copper_grate");
      f.set([cx, y - 1, cz], "sea_lantern");
    }
  // The foot of the spine, behind the belly, on a bracket.
  for (const step of [0, 1, 2])
    f.box(
      [step - 7, 6 - step],
      [y - step, y - step],
      [step - 13, -9],
      step === 0 ? "bone_block" : TRIM,
    );
  // Ice falls here too. The room above is part of the trunk, so nothing can
  // check from here that these cells are free.
  f.set([0, y, 4], "waxed_copper_bulb[lit=true]");
  f.ctx.spot("rod", 0, y + 1, 4);
  for (const [x, z] of [
    [-2, -4],
    [1, -5],
    [-2, 0],
    [1, 2],
    [4, 4],
  ] as const)
    f.ctx.spot("strike", x, y + 1, z);
  // The belly leaves the cells above the way in to us.
  const [xs, , zs] = HATCH;
  f.hollow(xs, [y + 1, y + 1], zs);
}

/** Up the standing leg: boot, shin, knee, thigh, belly (feet y 30). */
export function standWay(f: Forge): void {
  kneeRoom(f, [-10, 13, 5]);
  shin(f, 3);
  bellyFloor(f, 29);
  boneStair(f, BONE, { at: [-11, 13, 0], from: "southwest", flights: 7 });
  f.box([-8, -4], [30, 30], [-1, -1], RAIL);
  f.box([-4, -4], [30, 30], [0, 2], RAIL);
  f.box([-8, -7], [30, 30], [2, 2], RAIL);
  kneeIce(f, 3);
}

/** Up the kneeling leg: boot, shin, knee, along the thigh, belly (y 17). */
export function kneeWay(f: Forge): void {
  kneeRoom(f, [-10, 13, 15]);
  shin(f, 11);
  bellyFloor(f, 16);
  f.box([-5, -5], [17, 17], [2, 6], RAIL);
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
    f.box([-9, -9], [14, 17], [z, z], "iron_chain");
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
  kneeIce(f, 11);
}
