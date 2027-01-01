/** The gear hall: the train of wheels that turns everything above. */
import { disc, EMPTY, type Brush } from "./paint.ts";
import { BULB, COPPER, CUT, DARK, HALL, MIDDLE, ROOM } from "./stuff.ts";
import { gear } from "./gear.ts";
import { flight } from "./flight.ts";

const IRON = "waxed_exposed_copper";

export function hall(b: Brush): void {
  const top = MIDDLE - 1;
  b.paint(disc(ROOM, [HALL, top]), ({ x, y, z, r }) => {
    if (r >= ROOM) return null;
    if (y > HALL) return EMPTY;
    if (Math.abs(r - 6.5) < 0.5) return CUT;
    return (Math.floor(x / 2) + Math.floor(z / 2)) % 2 === 0
      ? "polished_granite"
      : DARK;
  });
  arbor(b);
  flight(b, { side: -1, floor: HALL, rise: MIDDLE - HALL });
  works(b);
}

/** The main shaft with its wheel, and the two it drives. */
function arbor(b: Brush): void {
  b.paint({ x: [-1, 1], y: [HALL, MIDDLE - 1], z: [-1, 1] }, ({ x, y, z }) =>
    Math.abs(x * z) === 1 && y > HALL + 2 && y < 12 ? EMPTY : CUT,
  );
  gear(b, { at: [0, 12, 0], plane: "flat", radius: 5, teeth: 16, spokes: 6 });
  for (const [x, z] of [
    [0, 4],
    [0, -4],
    [4, 0],
    [-4, 0],
  ] as const)
    b.put(x, 13, z, "light[level=15]");
  const driven = [
    [7, 4],
    [-3, -7],
  ] as const;
  for (const [x, z] of driven) {
    gear(b, { at: [x, 12, z], plane: "flat", radius: 2, teeth: 8, rim: IRON });
    b.paint({ x: [x, x], y: [HALL + 1, MIDDLE - 1], z: [z, z] }, ({ y }) =>
      y === 12 ? COPPER : "waxed_lightning_rod[facing=up]",
    );
    b.put(x, HALL + 1, z, COPPER);
  }
}

/** The great wheel on the back wall, and the bench of whoever kept it. */
function works(b: Brush): void {
  const wheel = { plane: "front", radius: 3.4, teeth: 14, spokes: 5 } as const;
  b.paint({ x: [-1, 9], y: [HALL + 1, MIDDLE - 1], z: [-12, -9] }, ({ r }) =>
    r < ROOM ? DARK : null,
  );
  gear(b, { ...wheel, at: [4, 10, -8] });
  b.put(4, 10, -7, COPPER);
  for (const [x, y] of [
    [0, 13],
    [7, 13],
    [0, 7],
    [7, 7],
  ] as const)
    b.put(x, y, -9, BULB);
  // A tooth has come off the wheel. It lies on the bench with the tools.
  const bench = [
    ["barrel[facing=up]", 9, 0],
    ["smithing_table", 9, -1],
    ["crafting_table", 9, -2],
    ["chest[facing=west]", 9, -4],
  ] as const;
  for (const [what, x, z] of bench) b.put(x, HALL + 1, z, what);
  b.put(9, HALL + 2, 0, "lantern");
  b.put(9, HALL + 2, -2, IRON);
  for (const [x, z] of [
    [-5, 8],
    [5, 8],
    [9, -6],
    [-6, -9],
  ] as const) {
    b.put(x, HALL + 1, z, BULB);
  }
}
