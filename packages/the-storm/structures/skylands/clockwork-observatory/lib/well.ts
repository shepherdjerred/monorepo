/**
 * The stair from the gear hall down to the vault: one square turn round the
 * main arbor, twelve blocks deep. Copper shutters close it at hall level.
 */
import { EMPTY, type Brush, type Cell } from "./paint.ts";
import { BULB, CUT, DARK, HALL } from "./stuff.ts";

type Flight = {
  cells: (along: number, wide: number) => readonly [number, number];
  facing: string;
};

/** From the top down; `along` runs 1, 0, -1 in the direction you walk. */
const FLIGHTS: readonly Flight[] = [
  { cells: (along, wide) => [wide, along], facing: "south" },
  { cells: (along, wide) => [along, -wide], facing: "east" },
  { cells: (along, wide) => [-wide, -along], facing: "north" },
  { cells: (along, wide) => [-along, wide], facing: "west" },
];

const square = ({ x, z }: Cell) => Math.max(Math.abs(x), Math.abs(z));
/** The corner of the hall floor where the stair begins. */
const head = ({ x, z }: Cell) => x > 1 && z > 1;

export function well(b: Brush): void {
  const region = { x: [-3, 3], z: [-3, 3] } as const;
  b.paint({ ...region, y: [-6, HALL] }, (c) => {
    if (square(c) > 1) return EMPTY;
    const face = Math.abs(c.x) + Math.abs(c.z) === 1;
    return face && (c.y + 9) % 4 === 0 ? BULB : CUT;
  });
  b.paint({ ...region, y: [HALL, HALL] }, (c) => {
    if (square(c) < 2) return null;
    return head(c) ? DARK : "waxed_copper_grate";
  });
  FLIGHTS.forEach(({ cells, facing }, turn) => {
    for (const wide of [2, 3])
      for (const along of [1, 0, -1]) {
        const y = HALL - turn * 3 - (1 - along);
        const [x, z] = cells(along, wide);
        b.put(x, y, z, `${CUT}_stairs[facing=${facing},half=bottom]`);
        b.put(x, y - 1, z, CUT);
      }
  });
  // Landings at the corners, and a low wall along the outside.
  const corners = [
    [1, -1, 2],
    [-1, -1, -1],
    [-1, 1, -4],
  ] as const;
  for (const [sx, sz, y] of corners)
    b.paint({ ...region, y: [y, y] }, ({ x, z }) =>
      x * sx > 1 && z * sz > 1 ? DARK : null,
    );
  b.paint({ x: [-4, 4], z: [-4, 4], y: [-6, HALL - 1] }, (c) => {
    if (square(c) !== 4) return null;
    const low = rail(c);
    return low !== null && c.y >= low - 1 && c.y <= low + 2 ? CUT : null;
  });
}

/** A kerb round the well, open at the corner where the stair begins. */
export function kerb(b: Brush): void {
  const y = HALL + 1;
  b.paint({ x: [-4, 4], z: [-4, 4], y: [y, y] }, (c) => {
    if (square(c) !== 4 || head(c)) return null;
    return Math.abs(c.x) === Math.abs(c.z) ? BULB : CUT;
  });
  b.paint({ x: [1, 1], z: [2, 3], y: [HALL, y] }, () => CUT);
}

const clamp = (v: number) => Math.max(-1, Math.min(2, v));

/** Height of the tread beside a cell of the outer wall. */
function rail({ x, z }: Cell): number | null {
  if (x === 4) return HALL - 1 + Math.min(0, clamp(z) - 1);
  if (z === -4) return HALL - 4 + Math.min(0, clamp(x) - 1);
  if (x === -4) return HALL - 7 + Math.min(0, clamp(-z) - 1);
  return x > 1 ? null : HALL - 10 + Math.min(0, clamp(-x) - 1);
}
