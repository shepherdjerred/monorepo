/** The stair every floor shares, its parapets and the shaft around it. */
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { onFace, square, type Kit } from "./kit.ts";

/** What one storey builds its stair from, so no two rooms share a stair. */
export type StairStyle = {
  /** Slab id of the treads. */
  tread: string;
  /** Solid stepped string beside the treads; rails stand on it. */
  string: Material;
  rail: Material;
  post: Material;
};

/** A cell of the stair: a stair block rising one way, or a slab to step on. */
type Tread = readonly [
  x: number,
  cell: number,
  z: number,
  lay: Dir | "top" | "bottom",
];

/**
 * The outer lane of one turn: two steps on each side and a landing of slabs at
 * each corner. The last slab is half a step, level with a floor that begins at
 * the front.
 */
const OUTER: readonly Tread[] = [
  [1, 0, 2, "right"],
  [2, 0, 2, "top"],
  [2, 0, 1, "top"],
  [2, 1, 0, "back"],
  [2, 2, -1, "back"],
  [2, 2, -2, "top"],
  [1, 2, -2, "top"],
  [0, 3, -2, "left"],
  [-1, 4, -2, "left"],
  [-2, 4, -2, "top"],
  [-2, 4, -1, "top"],
  [-2, 5, 0, "front"],
  [-2, 6, 1, "front"],
  [-2, 6, 2, "top"],
  [-1, 7, 2, "bottom"],
  [0, 7, 2, "right"],
];
/** The inner lane: every step lies level with one of the outer lane. */
const INNER: readonly Tread[] = [
  [1, 0, 1, "right"],
  [1, 1, 0, "back"],
  [1, 2, -1, "back"],
  [0, 3, -1, "left"],
  [-1, 4, -1, "left"],
  [-1, 5, 0, "front"],
  [-1, 6, 1, "front"],
  [0, 7, 1, "right"],
];
const INNER_SLAB = "polished_deepslate_slab";

/** Lays treads in one stone; `slab` is the id of its slab. */
function lay(k: Kit, y: number, cells: readonly Tread[], slab: string): void {
  const step = slab.replace("_slab", "_stairs");
  for (const [x, cell, z, way] of cells)
    k.set(
      x,
      y + cell,
      z,
      way === "top" || way === "bottom"
        ? k.mat.block(slab, { type: way })
        : k.stair(step, way, "bottom"),
    );
}

/** One turn of treads round the newel, in cells y .. y + 7. */
function treads(k: Kit, y: number, tread: string, light: Material): void {
  k.box([-2, 2, y, y + 7, -2, 2], k.air);
  lay(k, y, OUTER, tread);
  lay(k, y, INNER, INNER_SLAB);
  for (let i = 0; i < 8; i += 1) k.set(0, y + i, 0, i === 3 ? light : k.m.dark);
}

/** One turn of the stair inside the lined shaft; the next turn joins on top. */
export function shaftTurn(k: Kit, y: number): void {
  treads(k, y, "polished_tuff_slab", "chiseled_tuff_bricks");
}

/** The cells outside a tread, round the corner where the stair turns. */
function outside([x, z]: readonly [number, number]): [number, number][] {
  const cells: [number, number][] = [];
  const ox = Math.sign(x) * 3;
  const oz = Math.sign(z) * 3;
  if (Math.abs(x) === 2) cells.push([ox, z]);
  if (Math.abs(z) === 2) cells.push([x, oz]);
  if (cells.length === 2) cells.push([ox, oz]);
  return cells;
}

/**
 * A stepped string round a free-standing turn with a rail on it. Each rail
 * block ends against the next step of the string, so the line is unbroken.
 */
function parapet(k: Kit, y: number, style: StairStyle): void {
  for (const [tx, c, tz] of OUTER) {
    for (const [x, z] of outside([tx, tz])) {
      if (z === 3 && Math.abs(x) <= 1) continue;
      // At the foot the rail starts on the floor: a string there is a step
      // from which one could walk round the outside.
      k.set(x, y + c, z, c === 0 ? style.rail : style.string);
      // Two high: one block could be stepped onto from the next tread up.
      const top = Math.min(c + 2, 5);
      if (top > c) k.box([x, x, y + c + 1, y + top, z, z], style.rail);
    }
  }
}

/**
 * Closes the side of the stair head where no further turn begins. Without it,
 * one step to the right of the top tread is a 7 block fall.
 */
function capHead(k: Kit, y: number): void {
  k.box([1, 1, y + 7, y + 7, 0, 2], k.m.frame);
}

/** The last turn in the rock, where the stair comes up into the open. */
export function shaftHead(k: Kit, y: number): void {
  shaftTurn(k, y);
  capHead(k, y);
}

/** A free-standing turn in a room, in cells y .. y + 7. */
export function openTurn(
  k: Kit,
  y: number,
  style: StairStyle,
  capped = true,
): void {
  treads(k, y, style.tread, "sea_lantern");
  parapet(k, y, style);
  if (capped) capHead(k, y);
}

type Landing = {
  /** False where the stair goes on up, through the ceiling. */
  capped?: boolean;
  /** True where the warders' stair comes up through the floor. */
  open?: boolean;
};

/**
 * The end of the stair from above: one turn down to a landing half way up the
 * room (feet -8). You leave it at the front; the way on lies across the room.
 */
export function arrival(
  k: Kit,
  style: StairStyle,
  landing: Landing = {},
): void {
  const { capped = true, open = false } = landing;
  k.each([-3, 3, -9, -8, -3, 3], (x, y, z) => {
    const rim = square(x, z) === 3;
    if (y === -9) k.set(x, y, z, rim ? k.m.frame : k.m.floor);
    else if (rim && !(z === 3 && Math.abs(x) <= 1)) k.set(x, y, z, style.rail);
  });
  openTurn(k, -8, style, capped);
  // You come from the front here, so the foot is two slabs and not a step that
  // rises to the right.
  lay(k, -8, [[1, 0, 2, "bottom"]], style.tread);
  lay(k, -8, [[1, 0, 1, "top"]], INNER_SLAB);
  if (open) return;
  // It hangs on a stepped corbel.
  k.solid([-2, 2, -12, -10, -2, 2], (x, y, z) => square(x, z) <= 12 + y, {
    material: k.m.dark,
    stairs: "polished_blackstone_brick_stairs",
  });
  k.pendant(0, -13, 0, 1);
}

/**
 * Widens the front of a landing to five, so that the two doors of the warders'
 * stair open onto it. `corner` closes the turn where a narrower bridge begins.
 */
export function apron(k: Kit, style: StairStyle, corner: boolean): void {
  k.each([-3, 3, -9, -6, 4, 5], (x, y, z) => {
    const edge = Math.abs(x) === 3;
    if (y === -9) k.set(x, y, z, edge ? k.m.frame : k.m.floor);
    else if (!edge) k.set(x, y, z, k.air);
    else if (y === -8) k.set(x, y, z, style.rail);
  });
  if (!corner) return;
  for (const x of [-3, 3]) {
    k.set(x, -9, 6, k.m.frame);
    k.set(x, -8, 6, style.rail);
    k.set(x, -8, 5, k.m.frame);
    k.set(x, -7, 5, k.m.lamp);
  }
}

/**
 * The head of the stair down: rails round the hole in a floor. The way in is
 * at the front, at x -1 and 0. Where no warders' stair goes on up from here,
 * the open side of the top step is railed too.
 */
export function stairHead(
  k: Kit,
  feet: number,
  style: StairStyle,
  ends = true,
): void {
  k.each([-3, 3, feet, feet, -3, 3], (x, y, z) => {
    if (square(x, z) !== 3 || (z === 3 && (x === -1 || x === 0))) return;
    const corner = Math.abs(x) === 3 && Math.abs(z) === 3;
    k.set(x, y, z, corner ? style.post : style.rail);
    if (corner) k.set(x, y + 1, z, k.m.lamp);
  });
  if (!ends) return;
  k.box([1, 1, feet, feet, 0, 2], style.rail);
  // A whole block on the newel: past a thin post one could edge round it.
  k.set(0, feet, 0, k.m.dark);
  k.set(0, feet + 1, 0, k.m.lamp);
}

/**
 * The warders' stair, both lanes. It starts from the floor of the room in front
 * and climbs four steps straight, so it has its full height where the doors are.
 */
const WARDER_OUTER: readonly Tread[] = [
  [1, 0, 2, "back"],
  [2, 0, 2, "back"],
  [2, 1, 1, "back"],
  [2, 2, 0, "back"],
  [2, 3, -1, "back"],
  [2, 3, -2, "top"],
  [1, 3, -2, "top"],
  [0, 4, -2, "left"],
  [-1, 5, -2, "left"],
  [-2, 5, -2, "top"],
  [-2, 5, -1, "top"],
  [-2, 6, 0, "front"],
  [-2, 7, 1, "front"],
];
const WARDER_INNER: readonly Tread[] = [
  [1, 1, 1, "back"],
  [1, 2, 0, "back"],
  [1, 3, -1, "back"],
  [0, 4, -1, "left"],
  [-1, 5, -1, "left"],
  [-1, 6, 0, "front"],
  [-1, 7, 1, "front"],
];

function warderTreads(k: Kit, y: number, style: StairStyle): void {
  const { m } = k;
  k.box([-2, 2, y, y + 7, -2, 2], k.air);
  lay(k, y, WARDER_OUTER, style.tread);
  lay(k, y, WARDER_INNER, INNER_SLAB);
  for (const [tx, cell, tz] of WARDER_OUTER) {
    for (const [x, z] of outside([tx, tz])) {
      if (cell > 0) k.set(x, y + cell, z, style.string);
      const rails = Math.min(cell + 2, 6);
      if (rails > cell)
        k.box([x, x, y + cell + 1, y + rails, z, z], style.rail);
    }
  }
  // The way in, straight from the floor of the room.
  k.box([1, 2, y, y + 3, 3, 3], k.air);
  for (let i = 0; i < 8; i += 1)
    k.set(0, y + i, 0, i === 3 ? "sea_lantern" : m.dark);
  // The top: a small floor behind the doors, and the wall beside it.
  k.box([-2, -1, y + 7, y + 7, 2, 2], m.floor);
  k.box([0, 0, y + 7, y + 7, 1, 2], m.dark);
}

/** Two iron doors, and the plates that open them from the stair side only. */
function warderDoors(k: Kit, feet: number): void {
  const { m, mat } = k;
  for (const [x, hinge] of [
    [-1, "left"],
    [-2, "right"],
  ] as const) {
    for (const [dy, half] of ["lower", "upper"].entries())
      k.set(
        x,
        feet + dy,
        3,
        mat.block("iron_door", { facing: "south", half, hinge, open: "false" }),
      );
    k.set(x, feet + 2, 3, m.frame);
    k.box([x, x, feet + 3, feet + 5, 3, 3], m.bars);
    k.set(x, feet, 2, mat.block("polished_blackstone_pressure_plate"));
  }
  k.box([-3, -3, feet, feet + 2, 3, 3], m.frame);
  // Between the two stairs: a wall, with a light over the doors.
  k.box([0, 0, feet, feet + 6, 1, 1], m.bars);
  k.box([0, 0, feet, feet + 6, 2, 2], m.dark);
  k.set(0, feet + 2, 2, "sea_lantern");
}

/**
 * The warders' stair: the turn that is missing between the head of the stair
 * down and the landing above it. Its doors open only for someone who comes up,
 * so the way down leads through the room and the way back does not.
 */
export function warderStair(k: Kit, feet: number, style: StairStyle): void {
  warderTreads(k, feet, style);
  warderDoors(k, feet + 8);
}

/** Lined shaft walls around one turn, with lantern niches. */
export function shaftLining(k: Kit, y: number): void {
  const { m } = k;
  k.each([-4, 4, y, y + 7, -4, 4], (x, cy, z) => {
    if (square(x, z) < 3) return;
    // The outer course is ragged, so the lining bonds with the rock.
    const niche = Math.min(Math.abs(x), Math.abs(z)) <= 1;
    if (
      !niche &&
      square(x, z) === 4 &&
      k.ctx.noise(x * 3 + cy, z * 3 - cy, { scale: 4, salt: 7 }) > 0.55
    )
      return;
    const rib = Math.abs(x) >= 3 && Math.abs(z) >= 3;
    k.set(x, cy, z, rib || cy === y + 7 ? m.frame : m.deep);
  });
  for (const [face, h] of [
    ["right", 4],
    ["back", 6],
    ["left", 1],
  ] as const) {
    const [x, z] = onFace(face, 0, 3);
    k.set(x, y + h, z, m.lamp);
    k.set(x, y + h + 1, z, k.air);
  }
  // The front niche sits above the tread that passes there.
  k.set(0, y + 2, 3, m.lamp);
  k.set(0, y + 3, 3, k.air);
}
