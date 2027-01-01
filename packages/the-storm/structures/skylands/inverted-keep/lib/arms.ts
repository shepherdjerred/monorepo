/** Racks, forge and sparring gear of the armoury. */
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { FACING, INWARD, onFace, type Kit } from "./kit.ts";

/** Writes along a wall: u along the face, d out from the axis. */
function wallPen(k: Kit, face: Dir) {
  return (u: number, y: number, d: number, id: string) => {
    const [x, z] = onFace(face, u, d);
    k.set(x, y, z, k.mat.block(id));
  };
}

/** Spears upright in a stand, blades on hooks over them. */
function spearRack(k: Kit, face: Dir, us: readonly number[]): void {
  const put = wallPen(k, face);
  const facing = FACING[INWARD[face]];
  us.forEach((u, i) => {
    put(u, -16, 10, "stripped_dark_oak_wood");
    const spear = i % 2 === 0;
    const metal = i % 4 === 0 ? "waxed_lightning_rod" : "lightning_rod";
    if (spear) {
      put(u, -15, 10, `${metal}[facing=up]`);
      put(u, -14, 10, `${metal}[facing=up]`);
    } else {
      put(u, -14, 10, `tripwire_hook[facing=${facing}]`);
      put(u, -13, 10, `tripwire_hook[facing=${facing}]`);
    }
  });
}

/** Shields on the wall, two colours of the same house. */
function shields(k: Kit, face: Dir, us: readonly number[]): void {
  const put = wallPen(k, face);
  const facing = FACING[INWARD[face]];
  us.forEach((u, i) => {
    const colour = i % 2 === 0 ? "light_blue" : "gray";
    put(u, -13, 10, `${colour}_wall_banner[facing=${facing}]`);
  });
}

/** The forge: a hooded hearth in the back right corner, still warm. */
function forge(k: Kit): void {
  const { set, mat } = k;
  const put = (x: number, y: number, z: number, id: string) => {
    set(x, y, z, mat.block(id));
  };
  // Hearth and hood between the wall and the posts of the walk.
  k.box([9, 10, -16, -16, -5, -4], "polished_blackstone_bricks");
  put(10, -15, -5, "campfire[lit=true,facing=west,signal_fire=false]");
  put(10, -15, -4, "campfire[lit=true,facing=west,signal_fire=false]");
  for (const z of [-5, -4]) {
    put(9, -12, z, "polished_blackstone_brick_stairs[facing=east,half=top]");
    k.box([10, 10, -12, -10, z, z], "polished_blackstone_bricks");
    k.box([9, 9, -11, -10, z, z], "polished_blackstone_bricks");
  }
  k.box([10, 10, -16, -10, -3, -3], "polished_blackstone_bricks");
  put(10, -16, -6, "blast_furnace[facing=west,lit=true]");
  put(10, -15, -6, "blast_furnace[facing=west,lit=true]");
  put(7, -16, -4, "anvil[facing=north]");
  put(7, -16, -6, "water_cauldron[level=3]");
  put(5, -16, -9, "smithing_table");
  put(6, -16, -9, "grindstone[face=floor,facing=south]");
  put(4, -16, -9, "barrel[facing=up]");
  put(4, -15, -9, "lantern");
}

/** A straw man on a post, and the corner posts of the ring. */
function sparring(k: Kit): void {
  const { set, mat } = k;
  for (const [x, z, facing] of [
    [6, 3, "west"],
    [5, 6, "north"],
  ] as const) {
    set(x, -16, z, mat.block("dark_oak_fence"));
    set(x, -15, z, mat.block("hay_block", { axis: "y" }));
    set(x, -14, z, mat.block("carved_pumpkin", { facing }));
  }
  // Blunted weapons lie where they were dropped.
  set(-5, -16, 5, mat.block("lightning_rod", { facing: "east" }));
  set(-6, -16, 3, mat.block("lightning_rod", { facing: "south" }));
}

/** Butts against the left wall, and what a quartermaster keeps. */
function butts(k: Kit): void {
  const put = wallPen(k, "left");
  for (const u of [4, 5]) {
    put(u, -16, 10, "hay_block[axis=y]");
    put(u, -15, 10, "target");
  }
  put(-4, -16, 10, "fletching_table");
  put(-5, -16, 10, "barrel[facing=up]");
  put(-5, -15, 10, "barrel[facing=up]");
  put(-4, -15, 10, "soul_lantern");
}

/** Arrows and a bench for the archers upstairs. */
function walkStores(k: Kit): void {
  for (const [face, u] of [
    ["right", 0],
    ["left", 0],
    ["back", 4],
  ] as const) {
    const put = wallPen(k, face);
    put(u, -8, 10, "barrel[facing=up]");
    put(u - 1, -8, 10, "dark_oak_slab[type=bottom]");
    put(u, -7, 10, "soul_lantern");
  }
}

export function armsAndForge(k: Kit): void {
  spearRack(k, "front", [-5, -4, -3]);
  spearRack(k, "front", [3, 4, 5]);
  spearRack(k, "back", [3, 4, 5]);
  spearRack(k, "right", [-6, -5, -4, -3]);
  shields(k, "back", [-5, -4, -3]);
  forge(k);
  sparring(k);
  butts(k);
  walkStores(k);
  k.set(-3, -16, -10, k.mat.block("chest", { facing: "south" }));
}
