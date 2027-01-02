import {
  across,
  arrival,
  exit,
  flight,
  frame,
  gallery,
  LEFT,
  RIGHT,
  room,
  type Frame,
  type Part,
} from "./frame.ts";

const BIRCH = "stripped_birch_wood";
/** The edges of the map inside the room. */
const MAP = { xs: [6, 21], zs: [-12, 7] } as const;
/** Walking level of the bridge over the map. */
const BRIDGE = 5;

function inMap(x: number, z: number): boolean {
  return x >= MAP.xs[0] && x <= MAP.xs[1] && z >= MAP.zs[0] && z <= MAP.zs[1];
}

/** Height of the modelled land, 0 for sea. */
function relief(f: Frame, x: number, z: number): number {
  // Open sea where the stair from the bridge comes down.
  if (x < 12 && z > -11 && z < -3) return 0;
  const h = f.grain(x * 1.3, z * 1.3, 6) * 9 - 4.6;
  return Math.max(0, Math.min(3, Math.ceil(h)));
}

/** The map: glass sea lit from below, and islands in the colours of maps. */
function map(f: Frame): void {
  const land = ["lime_terracotta", "green_terracotta", "calcite"];
  across(MAP.xs, MAP.zs, (x, z) => {
    const deep = (x * 3 + z * 5) % 7 === 0;
    f.put(x, -2, z, deep ? "sea_lantern" : "light_blue_concrete");
    f.put(x, -1, z, "light_blue_stained_glass");
    const h = relief(f, x, z);
    for (let y = 0; y < h; y += 1)
      f.put(x, y, z, h === 1 ? "yellow_terracotta" : (land[y] ?? BIRCH));
  });
}

/** Little towers and copper pins: the places that somebody had been to. */
function pins(f: Frame): void {
  across(MAP.xs, MAP.zs, (x, z) => {
    const h = relief(f, x, z);
    if (h < 2 || (x * 7 + z * 11) % 13 !== 0) return;
    const tower = (x + z) % 2 === 0;
    f.put(x, h, z, tower ? "sandstone_wall" : "waxed_lightning_rod[facing=up]");
  });
}

/** The bridge over the map, and the stair from it to the floor. */
function bridge(f: Frame): void {
  const y = BRIDGE - 1;
  f.fill([11, 15], [y, y], [-9, 7], BIRCH);
  f.fill([12, 14], [y, y], [-8, 7], "light_blue_stained_glass");
  for (const z of [5, -1]) f.fill([12, 14], [y, y], [z, z], BIRCH);
  f.fill([11, 15], [BRIDGE, BRIDGE], [-9, 7], "birch_fence");
  f.fill([12, 14], [BRIDGE, BRIDGE], [-8, 7], f.air);
  for (let i = 0; i < 5; i += 1) {
    const x = 11 - i;
    const top = y - i;
    f.fill([x, x], [0, top], [-9, -5], BIRCH);
    f.fill(
      [x, x],
      [top, top],
      [-8, -6],
      "birch_stairs[facing=east,half=bottom]",
    );
    f.fill([x, x], [top + 1, BRIDGE + 2], [-8, -6], f.air);
    for (const z of [-9, -5]) f.fill([x, x], [top + 1, top + 2], [z, z], BIRCH);
  }
  for (const z of [5, -1, -9])
    for (const x of [11, 15]) f.fill([x, x], [0, y], [z, z], BIRCH);
}

/** The draughting table, where one island was being cut out. */
function draughting(f: Frame): void {
  f.put(23, 0, -2, "cartography_table");
  f.put(23, 0, -3, "birch_planks");
  f.put(23, 1, -3, "lantern");
  f.put(23, 0, -5, "barrel[facing=up]");
  f.put(4, 0, 4, "loom[facing=east]");
  f.put(4, 0, 2, "chest[facing=east]");
  f.put(4, 0, -4, "birch_stairs[facing=west,half=bottom]");
  for (const [x, z] of [
    [4, 8],
    [22, 8],
    [22, -14],
    [13, -14],
    [13, 12],
    [20, 13],
    [6, 13],
  ] as const) {
    f.put(x, 0, z, "birch_fence");
    f.put(x, 1, z, "lantern");
  }
}

/** A compass rose on the back wall, as tall as the room. */
function compass(f: Frame): void {
  across([-7, 7], [-5, 5], (u, v) => {
    const r = Math.hypot(u, v);
    const [far, near] = [
      Math.max(Math.abs(u), Math.abs(v)),
      Math.min(Math.abs(u), Math.abs(v)),
    ];
    if (r > 5.3) return;
    const needle = near <= Math.max(0, (5 - far) / 4);
    const ring = r > 4.3 ? "waxed_cut_copper" : "smooth_quartz";
    f.put(13 + u, 6 + v, -16, needle ? "blue_concrete" : ring);
  });
}

/** Older maps on the side walls, between birch posts. */
function wallMaps(f: Frame): void {
  for (const x of [2, 24])
    for (const z of [5, -2, -9]) {
      if (x === 2 && z === -9) continue;
      across([-2, 2], [0, 3], (u, v) => {
        const sea = f.grain(z * 9 + u * 3 + x, v * 3, 3) < 0.52;
        f.put(x, 5 + v, z + u, sea ? "cyan_terracotta" : "yellow_terracotta");
      });
      for (const y of [4, 9]) f.fill([x, x], [y, y], [z - 3, z + 3], BIRCH);
      for (const end of [z - 3, z + 3])
        f.fill([x, x], [0, 11], [end, end], BIRCH);
    }
}

/** Deep square coffers, each with one dim lamp. */
function coffers(f: Frame): void {
  across([LEFT, RIGHT], [-15, 15], (x, z) => {
    if (x % 5 === 3 || z % 5 === 0) f.put(x, 11, z, "smooth_sandstone");
  });
  for (let x = 5; x <= 22; x += 5)
    for (let z = -13; z <= 14; z += 5) {
      const lit = (x + z) % 2 === 0;
      if (lit) f.put(x, 12, z, "ochre_froglight");
    }
}

/** The Chart Room: cross the sky over a map of it. */
export const chart: Part = (ctx, place) => {
  const f = frame(ctx, place);
  room(f, [-15, 15], {
    wall: "smooth_sandstone",
    floor: (x, z) => {
      if (inMap(x, z)) return "light_blue_stained_glass";
      const kerb = inMap(x - 1, z) || inMap(x + 1, z);
      return kerb || inMap(x, z - 1) || inMap(x, z + 1)
        ? "waxed_cut_copper"
        : "birch_planks";
    },
    ceiling: () => "chiseled_sandstone",
  });
  coffers(f);
  compass(f);
  wallMaps(f);
  map(f);
  pins(f);
  arrival(f, "smooth_sandstone", BIRCH);
  exit(f, BIRCH);
  const rail = "birch_fence";
  gallery(f, 15, { deck: "birch_planks", edge: BIRCH, rail, gap: [12, 14] });
  flight(
    f,
    { xs: [12, 14], count: 3, sides: [11, 15] },
    { stair: "birch_stairs", body: BIRCH },
  );
  bridge(f);
  draughting(f);
  f.spots(
    ["riddle", 5, 0, -9],
    ["mark", 5, 0, 8],
    ["mark", 17, 0, 9],
    ["mark", 22, 0, -8],
    ["mark", 9, 0, -14],
    ["guard", 22, 0, 3],
    ["guard", 17, 0, -14],
    ["guard", 4, 0, -13],
  );
};
