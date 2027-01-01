/** The cells of the panopticon: eight kinds, behind real doors. */
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { FACES, FACING, INWARD, oct, onFace, type Kit } from "./kit.ts";

/** Writes one block of a cell: u along its wall, y from its floor, d outward. */
type Pen = (u: number, y: number, d: number, id: string) => void;
type Cell = {
  put: Pen;
  /** World facings along the cell's own axes, for beds, stairs and the like. */
  out: string;
  inward: string;
  /** Toward larger u. */
  along: string;
};
type Kind = (c: Cell) => void;

const COMPASS = ["south", "east", "north", "west"] as const;

/** A prisoner who still has a bed, a light and something to read. */
const bunk: Kind = ({ put, along }) => {
  put(-1, 0, 10, `gray_bed[part=foot,facing=${along}]`);
  put(0, 0, 10, `gray_bed[part=head,facing=${along}]`);
  put(-2, 0, 10, "barrel[facing=up]");
  put(-2, 1, 10, "white_candle[candles=2,lit=true]");
  put(2, 0, 10, "bookshelf");
};
/** Years in pale strokes on the wall. */
const tally: Kind = ({ put, inward, out }) => {
  for (const [u, y] of [
    [-2, 1],
    [-2, 2],
    [-1, 2],
    [-1, 3],
    [1, 2],
    [2, 1],
    [2, 2],
    [1, 3],
  ] as const)
    put(u, y, 10, `birch_button[face=wall,facing=${inward},powered=false]`);
  put(-2, 0, 9, `spruce_stairs[facing=${out},half=bottom]`);
  put(2, 0, 10, "skeleton_skull[rotation=2]");
  put(1, 0, 10, "gray_carpet");
  put(0, 0, 10, "gray_carpet");
};
/** The warden's room: the only warm light on the ring, and the keys. */
const warden: Kind = ({ put, inward, out }) => {
  put(-2, 0, 9, "dark_oak_planks");
  put(-1, 0, 9, "dark_oak_slab[type=top]");
  put(0, 0, 9, "dark_oak_planks");
  put(-2, 1, 9, "lantern");
  put(0, 1, 9, "white_candle[candles=1,lit=true]");
  put(-1, 0, 10, `dark_oak_stairs[facing=${out},half=bottom]`);
  put(2, 0, 10, `chiseled_bookshelf[facing=${inward}]`);
  put(2, 1, 10, `chest[facing=${inward}]`);
  for (const u of [-1, 0, 1]) put(u, 3, 10, `tripwire_hook[facing=${inward}]`);
};
/** The roof came in; the way through is over the heap. */
const collapsed: Kind = ({ put }) => {
  for (const [u, d, h] of [
    [8, 4, 2],
    [9, 4, 3],
    [10, 4, 4],
    [9, 5, 2],
    [10, 5, 3],
    [10, 6, 2],
    [9, 6, 1],
    [10, 7, 1],
  ] as const) {
    for (let y = 0; y < h; y += 1)
      put(u, y, d, (u + y + d) % 3 === 0 ? "tuff_bricks" : "cobbled_deepslate");
    put(u, h, d, "cobbled_deepslate_slab[type=bottom]");
  }
  put(8, 0, 7, "skeleton_skull[rotation=9]");
};
/** Water stands where the floor sank; it has nowhere to drain. */
const flooded: Kind = ({ put, inward }) => {
  for (const [u, d] of [
    [8, 5],
    [8, 6],
    [9, 5],
    [9, 6],
    [8, 7],
    [9, 7],
    [7, 8],
    [8, 8],
  ] as const) {
    put(u, -2, d, "deepslate_bricks");
    put(u, -1, d, "water");
  }
  put(9, 0, 4, `mossy_cobblestone_stairs[facing=${inward},half=bottom]`);
  put(8, 0, 4, "moss_carpet");
  put(10, 0, 5, "mossy_cobblestone");
  put(10, 1, 5, "moss_carpet");
};
/** A hole behind the bedding, hacked through to the cell next door. */
const escape: Kind = ({ put }) => {
  put(4, 0, 10, "cobbled_deepslate_slab[type=bottom]");
  put(5, 0, 10, "cobbled_deepslate");
  put(5, 1, 10, "white_candle[candles=1,lit=true]");
  put(9, 0, 5, "gray_wool");
  put(9, 0, 4, "gray_carpet");
};
/** Nobody came for these. */
const bones: Kind = ({ put }) => {
  put(9, 0, 5, "bone_block");
  put(9, 1, 5, "skeleton_skull[rotation=5]");
  put(8, 0, 4, "skeleton_skull[rotation=12]");
  put(10, 0, 4, "cobweb");
  put(4, 2, 10, "cobweb");
  put(5, 0, 9, "iron_chain[axis=x]");
};
/** A weaver, kept at work. */
const weaver: Kind = ({ put, inward }) => {
  put(9, 0, 4, `loom[facing=${inward}]`);
  put(8, 0, 4, "light_gray_wool");
  put(10, 0, 5, "barrel[facing=up]");
  put(10, 1, 5, "light_blue_wool");
  put(6, 0, 10, "light_gray_carpet");
  put(7, 0, 10, "light_gray_carpet");
  put(8, 1, 4, "white_candle[candles=2,lit=true]");
};

/** Which cell stands where. The back bay of both rings is the guard stair. */
const FACE_CELLS: Record<string, Partial<Record<Dir, [Kind, boolean]>>> = {
  lower: { front: [bunk, false], right: [tally, false], left: [tally, true] },
  upper: { front: [warden, true], right: [bunk, true], left: [bunk, false] },
};
const CORNER_CELLS: Record<
  string,
  readonly (readonly [number, number, Kind, boolean])[]
> = {
  lower: [
    [1, 1, escape, true],
    [-1, 1, collapsed, true],
    [-1, -1, bones, false],
    [1, -1, weaver, true],
  ],
  upper: [
    [1, 1, weaver, false],
    [-1, 1, flooded, true],
    [-1, -1, collapsed, true],
    [1, -1, bones, true],
  ],
};

/** A copper door in the bars, two high, with its frame. */
function door(
  k: Kit,
  [x, y, z]: readonly [number, number, number],
  facing: string,
  open: boolean,
): void {
  for (const [half, dy] of [
    ["lower", 0],
    ["upper", 1],
  ] as const)
    k.set(
      x,
      y + dy,
      z,
      k.mat.block("waxed_weathered_copper_door", {
        facing,
        half,
        hinge: "left",
        open: String(open),
      }),
    );
}

/** Walls between the cells and the bars across their fronts. */
function partitions(k: Kit, feet: number, top: number): void {
  const { m, set } = k;
  k.each([-10, 10, feet, top, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d < 7 || d > 10) return;
    const a = Math.abs(x);
    const b = Math.abs(z);
    const wall = (a === 3 && b >= 7) || (b === 3 && a >= 7);
    if (wall) set(x, y, z, d === 7 ? m.frame : m.deep);
    else if (d === 7)
      set(x, y, z, y > feet + 4 ? m.deep : y === feet + 4 ? m.frame : m.bars);
  });
}

function faceCell(k: Kit, face: Dir, feet: number, top: number): void {
  const cell = FACE_CELLS[feet === -16 ? "lower" : "upper"]?.[face];
  if (cell === undefined) return;
  const [kind, open] = cell;
  const turn = FACES.indexOf(face);
  const [dx, dz] = onFace(face, 1, 7);
  door(k, [dx, feet, dz], FACING[face], open);
  const [lx, lz] = onFace(face, 0, 8);
  k.pendant(lx, top, lz, feet === -16 ? 1 : 2);
  kind({
    put: (u, y, d, id) => {
      const [x, z] = onFace(face, u, d);
      k.set(x, feet + y, z, k.mat.block(id));
    },
    out: FACING[face],
    inward: FACING[INWARD[face]],
    along: COMPASS[(turn + 1) % 4] ?? "east",
  });
}

function cornerCell(
  k: Kit,
  [sx, sz, kind, open]: readonly [number, number, Kind, boolean],
  feet: number,
  top: number,
): void {
  const out = sz > 0 ? "south" : "north";
  // The half landing of the guard stair takes a strip of the lower back cell.
  const near = feet === -16 && sx > 0 && sz < 0 ? 6 : 5;
  door(k, [near * sx, feet, 7 * sz], out, open);
  for (const [a, b] of [
    [near, 9],
    [9, 5],
  ] as const)
    k.pendant(sx * a, top, sz * b, feet === -16 ? 1 : 2);
  kind({
    put: (u, y, d, id) => {
      k.set(u * sx, feet + y, d * sz, k.mat.block(id));
    },
    out,
    inward: sz > 0 ? "north" : "south",
    along: sx > 0 ? "east" : "west",
  });
}

/** One ring of cells. */
export function cellBlock(k: Kit, feet: number): void {
  const top = feet === -16 ? -10 : -3;
  const ring = feet === -16 ? "lower" : "upper";
  partitions(k, feet, top);
  for (const face of FACES) faceCell(k, face, feet, top);
  for (const cell of CORNER_CELLS[ring] ?? []) cornerCell(k, cell, feet, top);
  if (ring === "lower") {
    // The prisoner's tunnel, from the front right corner to the right cell.
    k.box([8, 8, -16, -15, 3, 3], k.air);
    k.set(8, -14, 3, "cobbled_deepslate");
    k.set(9, -15, 3, "cobbled_deepslate");
  }
}
