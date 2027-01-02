/** The four hanging towers of the crown, their bridges and their rooms. */
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { INWARD, type Kit } from "./kit.ts";

type Job = "library" | "quarters" | "stores" | "shrine";
type Tower = {
  x: number;
  z: number;
  /** Length of the roof; all differ, so the outline is not symmetric. */
  roof: number;
  job: Job;
};

/**
 * Towers stand clear of the curtain, so face-on there is sky between each one
 * and the storeys that hang in the middle.
 */
const TOWERS: readonly Tower[] = [
  { x: 21, z: 21, roof: 19, job: "library" },
  { x: -21, z: 21, roof: 27, job: "quarters" },
  { x: -21, z: -21, roof: 16, job: "stores" },
  { x: 21, z: -21, roof: 23, job: "shrine" },
];
const EAVES = 5.6;

export function towerDistance(x: number, z: number): number {
  return Math.min(...TOWERS.map((t) => Math.hypot(x - t.x, z - t.z)));
}

/** Stairs that match the crown's stone at a height. */
export function crownStairs(y: number): string {
  if (y > -13) return "andesite_stairs";
  return y > -24 ? "stone_brick_stairs" : "tuff_brick_stairs";
}

/** How far each wall column climbs into the uneven rock above y = 0. */
export function grip(k: Kit, x: number, z: number): number {
  return Math.round(
    4 + k.ctx.noise(x, z, { scale: 7, octaves: 2, salt: 3 }) * 6,
  );
}

/** Distance from a tower's own axis, and a box around it between two heights. */
function towerFrame(t: Tower) {
  return {
    dist: (x: number, z: number) => Math.hypot(x - t.x, z - t.z),
    box: (y0: number, y1: number) =>
      [t.x - 6, t.x + 6, y0, y1, t.z - 6, t.z + 6] as const,
    sx: Math.sign(t.x),
    sz: Math.sign(t.z),
  };
}

/** Outer face of a tower: corbelled cap, straight shaft, flared head. */
function towerRadius(y: number): number {
  if (y >= -3) return 5.5;
  if (y >= -24) return 4.5;
  return y === -25 ? 4.8 : 5.2;
}

function towerShell(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, box } = towerFrame(t);
  k.each(box(1, 9), (x, y, z) => {
    if (dist(x, z) <= 4.5 && y <= grip(k, x, z)) k.set(x, y, z, m.grip);
  });
  k.solid(box(-31, 0), (x, y, z) => dist(x, z) <= towerRadius(y), {
    material: m.crown,
    stairs: crownStairs,
    centre: [t.x, t.z],
  });
  k.each(box(-30, 0), (x, y, z) => {
    const d = dist(x, z);
    if (d <= 3.5) return;
    if (y === -18 && d <= 4.5) k.set(x, y, z, m.frame);
    if (d <= 4.5 || d > 5.5) return;
    if (y === -27) k.set(x, y, z, m.frame);
    if (y === -30) k.set(x, y, z, m.pale);
  });
}

function towerRoof(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, box } = towerFrame(t);
  // The roof: a slightly hollow cone aimed at the void.
  const cone = (y: number) =>
    Math.max(0.5, EAVES * ((t.roof + 31 + y) / t.roof) ** 0.92);
  k.solid(box(-31 - t.roof + 1, -31), (x, y, z) => dist(x, z) <= cone(y), {
    material: m.roof,
    stairs: "deepslate_tile_stairs",
    centre: [t.x, t.z],
  });
  // Lighter hips and a collar give the dark cone its volume.
  const collar = -31 - Math.round(t.roof * 0.45);
  k.each(box(-31 - t.roof + 2, -32), (x, y, z) => {
    const d = dist(x, z);
    if (d > cone(y) || d <= cone(y) - 1) return;
    if (y === collar || x === t.x || z === t.z) k.set(x, y, z, m.frame);
  });
  const end = -31 - t.roof;
  k.set(t.x, end + 1, t.z, m.pale);
  k.set(t.x, end, t.z, m.pale);
  k.set(t.x, end - 1, t.z, m.chain);
  k.set(t.x, end - 2, t.z, m.lampHung);
}

/** Covered bridge from the corner of the court to the tower. */
function bridge(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, sx, sz } = towerFrame(t);
  k.each([15, 20, -19, -11, 15, 20], (a, y, b) => {
    const side = Math.abs(a - b);
    const x = a * sx;
    const z = b * sz;
    if (dist(x, z) <= 3.5) return;
    if (side <= 1 && y >= -16 && y <= -13) k.set(x, y, z, k.air);
    else if (a + b < 32 || dist(x, z) <= 4.5) return;
    else if (side <= (y === -19 ? 1 : 3))
      k.set(x, y, z, y === -17 || y === -12 ? m.frame : m.tuff);
  });
  k.each([15, 19, -17, -17, 15, 19], (a, y, b) => {
    if (Math.abs(a - b) <= 1 && dist(a * sx, b * sz) > 3.5)
      k.set(a * sx, y, b * sz, m.floor);
  });
  k.set(16 * sx, -13, 16 * sz, m.lampHung);
}

/** Writes upright runs in a tower, `a` and `b` pointing outward. */
function towerPen(k: Kit, t: Tower) {
  const { sx, sz } = towerFrame(t);
  return (
    [a, b]: readonly [number, number],
    [y0, y1]: readonly [number, number],
    id: Material,
  ) => {
    const [x, z] = [t.x + a * sx, t.z + b * sz];
    k.box([x, x, y0, y1, z, z], id);
  };
}

const POST = "polished_tuff_wall";
const STEP = "polished_tuff_stairs";

/** The loft half way down: a floor over the outer half of the tower. */
function loft(k: Kit, t: Tower): void {
  const { m } = k;
  const column = towerPen(k, t);
  for (let b = -3; b <= 3; b += 1) {
    column([0, b], [-22, -22], m.frame);
    for (let a = 1; a <= 3; a += 1)
      if (Math.hypot(a, b) <= 3.5) column([a, b], [-22, -22], m.floor);
  }
  column([-1, 3], [-22, -22], m.frame);
  column([2, -2], [-21, -21], "barrel[facing=up]");
  column([2, -2], [-20, -20], m.lamp);
}

/**
 * One step of a flight, `a` and `b` outward from the tower's own axis. Each has
 * an upturned one under it, or the steps would only touch at their edges.
 */
function step(
  k: Kit,
  t: Tower,
  [a, y, b]: readonly [number, number, number],
  up: Dir,
): void {
  const column = towerPen(k, t);
  column([a, b], [y, y], k.stair(STEP, up, "bottom"));
  if (
    k.get(t.x + a * Math.sign(t.x), y - 1, t.z + b * Math.sign(t.z)) !== k.air
  )
    return;
  column([a, b], [y - 1, y - 1], k.stair(STEP, INWARD[up], "top"));
}

/** The flight from the upper room: five steps toward +b, down to the loft. */
function upperFlight(k: Kit, t: Tower, up: Dir): void {
  const { m } = k;
  const column = towerPen(k, t);
  for (let b = -2; b <= 2; b += 1) {
    if (b < 2) column([1, b], [-17, -17], k.air);
    step(k, t, [1, -19 - b, b], up);
  }
  // A grille to the loft, as long as the steps are high above its floor.
  column([2, 0], [-18, -18], m.bars);
  column([2, 1], [-19, -18], m.bars);
  // Round the hole in the floor above; the way in is at b -3.
  for (let b = -2; b <= 1; b += 1)
    for (const a of [0, 2]) column([a, b], [-16, -16], POST);
  column([1, 2], [-16, -16], POST);
}

/** The flights to the lookout, two wide: toward -b, and round once more. */
function lowerFlights(k: Kit, t: Tower, [up, back]: readonly [Dir, Dir]): void {
  const { m } = k;
  const column = towerPen(k, t);
  for (let b = 2; b >= -2; b -= 1) {
    const feet = b - 23;
    for (const a of [-1, -2]) step(k, t, [a, feet - 1, b], back);
    if (Math.abs(b) < 2) column([-3, b], [feet, feet + 1], m.bars);
    if (feet < -22) column([0, b], [feet, -23], m.bars);
  }
  for (const a of [-1, 0, 1])
    column([a, -3], [-27, -27], k.mat.block("polished_tuff_slab[type=top]"));
  column([0, -2], [-26, -26], m.bars);
  for (let b = -2; b <= 0; b += 1)
    for (const a of [1, 2]) step(k, t, [a, -29 - b, b], up);
}

/** The way down to the lookout: a stair round a grille, by way of the loft. */
function climb(k: Kit, t: Tower): void {
  const { sz } = towerFrame(t);
  const column = towerPen(k, t);
  loft(k, t);
  for (let b = -3; b <= 2; b += 1) column([0, b], [-21, -18], k.m.bars);
  column([0, 0], [-20, -20], "sea_lantern");
  const [up, back]: [Dir, Dir] = sz > 0 ? ["back", "front"] : ["front", "back"];
  upperFlight(k, t, up);
  lowerFlights(k, t, [up, back]);
}

/** Two rooms: one level with the court, a lookout in the head below it. */
function chambers(k: Kit, t: Tower): void {
  const { m } = k;
  const { dist, box, sx, sz } = towerFrame(t);
  k.each(box(-30, -10), (x, y, z) => {
    if (dist(x, z) > 3.5) return;
    k.set(x, y, z, y === -17 || y === -30 ? m.floor : k.air);
  });
  // The door to the bridge.
  k.each([17, 20, -16, -13, 17, 20], (a, y, b) => {
    if (Math.abs(a - b) <= (y === -13 ? 0 : 1)) k.set(a * sx, y, b * sz, k.air);
  });
  climb(k, t);
  k.set(t.x, -9, t.z, "sea_lantern");
}

/** Glass on both outward sides of the upper room, bars round the lookout. */
function openings(k: Kit, t: Tower): void {
  const { m } = k;
  const { sx, sz } = towerFrame(t);
  const glaze = (ax: number, az: number, du: number) => {
    const low = -14 + Math.abs(du);
    const [ox, oz] = [az === 0 ? 0 : du, ax === 0 ? 0 : du];
    const at = (d: number) => [t.x + ax * d + ox, t.z + az * d + oz] as const;
    const [x, z] = at(4);
    k.box([x, x, low, -10, z, z], m.glass);
    k.set(x, low - 1, z, m.pale);
    k.set(x, -9, z, m.frame);
  };
  for (const du of [-1, 0, 1]) {
    glaze(sx, 0, du);
    glaze(0, sz, du);
  }
  for (const [dx, dz] of [
    [0, sz],
    [0, -sz],
    [-sx, 0],
  ] as const) {
    for (let d = 4; d <= 6; d += 1) {
      const [x, z] = [t.x + dx * d, t.z + dz * d];
      k.box([x, x, -28, -26, z, z], d === 4 ? m.bars : k.air);
    }
  }
}

/** A block placed from a tower's own axis, `a` and `b` pointing outward. */
type Item = readonly [a: number, y: number, b: number, id: string];

/**
 * Each tower room has one job, and the lookout below it a second. Back towers
 * are mirrored, so their furniture faces the other way.
 */
const FURNITURE: Record<Job, readonly Item[]> = {
  library: [
    ...[-16, -15].flatMap((y) =>
      [-2, -1, 1, 2].map((b): Item => [3, y, b, "bookshelf"]),
    ),
    [0, -16, 2, "lectern[facing=north]"],
    [-2, -16, 2, "bookshelf"],
    // Below: a chart room.
    [0, -29, 2, "cartography_table"],
    [-1, -29, 2, "dark_oak_slab[type=top]"],
    [-1, -28, 2, "white_candle[candles=3,lit=true]"],
    [2, -29, 2, "chiseled_bookshelf[facing=north]"],
  ],
  quarters: [
    [2, -16, 2, "gray_bed[part=head,facing=west]"],
    [1, -16, 2, "gray_bed[part=foot,facing=west]"],
    [-1, -16, 3, "barrel[facing=up]"],
    [-1, -15, 3, "lantern"],
    // Below: a find, left by whoever kept watch.
    [0, -29, 3, "chest[facing=north]"],
    [-2, -29, 2, "dark_oak_stairs[facing=east,half=bottom]"],
  ],
  stores: [
    [0, -16, 3, "barrel[facing=up]"],
    [1, -16, 2, "barrel[facing=up]"],
    [2, -16, 2, "barrel[facing=up]"],
    [1, -15, 2, "barrel[facing=up]"],
    // Below: the watch fire, with its bell.
    [0, -29, 2, "soul_campfire"],
    [-2, -29, 1, "barrel[facing=up]"],
    [-1, -29, 2, "bell[attachment=floor,facing=north]"],
  ],
  shrine: [
    [0, -16, 3, "chiseled_tuff_bricks"],
    [0, -15, 3, "skeleton_skull[rotation=0]"],
    [2, -16, 2, "white_candle[candles=3,lit=true]"],
    [-1, -16, 2, "white_candle[candles=2,lit=true]"],
    // Below: what was offered here.
    [0, -29, 3, "chest[facing=south]"],
    [2, -29, 2, "decorated_pot[facing=south]"],
  ],
};
/** A lamp on a post in every lookout. */
const LOOKOUT_LAMP: readonly Item[] = [
  [-1, -29, -2, "polished_tuff_wall"],
  [-1, -28, -2, "soul_lantern"],
];

function rooms(k: Kit, t: Tower): void {
  const { sx, sz } = towerFrame(t);
  for (const [a, y, b, id] of [...FURNITURE[t.job], ...LOOKOUT_LAMP])
    k.set(t.x + a * sx, y, t.z + b * sz, k.mat.block(id));
}

export function hangingTowers(k: Kit): void {
  for (const t of TOWERS) {
    towerShell(k, t);
    towerRoof(k, t);
    chambers(k, t);
    openings(k, t);
    rooms(k, t);
  }
}
/** Bridges cut through the curtain, so they come after the court is cleared. */
export function towerBridges(k: Kit): void {
  for (const t of TOWERS) bridge(k, t);
}
