/** The top: dome, telescope, and the ring you can walk on. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { brush, disc, EMPTY, offBeat, type Brush, type Cell } from "./paint.ts";
import {
  BULB,
  COPPER,
  CUT,
  DARK,
  DRUM,
  glow,
  GREEN,
  LOFT,
  MIDDLE,
  PALE,
} from "./stuff.ts";
import { opening } from "./flight.ts";
import { telescope } from "./telescope.ts";
import { stand } from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const SHELL = 13.7;
const HOLLOW = 12.4;
/** The platform runs from the dome to here; the level ring stands outside it. */
const WALK = 17.6;
const LEVEL = 20.4;

function shell({ x, y, z, bearing }: Cell): string | null {
  const far = Math.hypot(x, y - LOFT - 1, z);
  if (far > SHELL) return null;
  if (far < HOLLOW) return EMPTY;
  // The slit runs from above the front wall to just past the top.
  const open = z > -3 && y > LOFT + 5;
  if (open && Math.abs(x) < 3) return EMPTY;
  if (open && Math.abs(x) === 3) return COPPER;
  if (y === LOFT + 5) return COPPER;
  if (y < LOFT + 5) return offBeat(bearing, 30, 15) < 5 ? COPPER : PALE;
  return offBeat(bearing, 30, 15) * Math.hypot(x, z) < 42
    ? "waxed_weathered_cut_copper"
    : GREEN;
}

function floors({ x, y, z, r, bearing }: Cell): string | null {
  if (r > LEVEL) return null;
  if (r > WALK) return y === LOFT || r > WALK + 0.9 ? level(y, bearing) : null;
  if (y > LOFT) return null;
  if (r > WALK - 0.9) return CUT;
  if (r >= DRUM) {
    const lamp = offBeat(bearing, 30) < 2.2 && Math.abs(r - 15.5) < 0.6;
    return lamp ? BULB : "smooth_stone";
  }
  if (r > HOLLOW - 0.5) return PALE;
  // A compass rose under the telescope.
  const star = Math.cos((bearing * Math.PI * 4) / 90) * 2.5 + 7;
  if (r < star) return (x + z) % 2 === 0 ? "calcite" : "polished_diorite";
  return "dark_prismarine";
}

/** The level ring: marks for every ten degrees, and a light at each thirty. */
function level(y: number, bearing: number): string | null {
  if (y === LOFT) return null;
  if (offBeat(bearing, 30) < 2) return BULB;
  return offBeat(bearing, 10) < 1.6 ? "waxed_oxidized_copper" : COPPER;
}

/** Brackets that carry the platform, and the weights that hang from it. */
function brackets(b: Brush): void {
  b.paint(disc(WALK, [LOFT - 4, LOFT - 1]), ({ y, r, bearing }) => {
    const reach = DRUM + (y - (LOFT - 4)) * 0.9 + 0.8;
    if (r < DRUM || r > Math.min(reach, WALK)) return null;
    return offBeat(bearing, 30, 15) * r < 20 ? PALE : null;
  });
  for (const z of [-1, 1]) {
    b.paint({ x: [-17, -15], y: [20, 23], z: [z * 3 - 1, z * 3 + 1] }, (c) =>
      Math.abs(c.x + 16) + Math.abs(c.z - z * 3) < 2 ? COPPER : null,
    );
    b.paint(
      { x: [-16, -16], y: [24, 25], z: [z * 3, z * 3] },
      () => "iron_chain",
    );
  }
}

/** The bond between the walkway and the level ring, and its control desk. */
function desk(b: Brush): void {
  b.paint(disc(LEVEL, [LOFT, LOFT]), ({ r }) =>
    r > WALK && r < WALK + 1.9 ? CUT : null,
  );
  b.paint({ x: [16, 16], y: [27, 27], z: [-2, 2] }, ({ z }) =>
    Math.abs(z) === 2 ? BULB : CUT,
  );
  for (const z of [-1, 0, 1])
    b.put(16, 28, z, "lever[face=floor,facing=west,powered=false]");
}

function furnish(b: Brush): void {
  b.paint({ x: [-14, -11], y: [27, 30], z: [-2, 2] }, ({ x, y, z, r }) => {
    if (y < 30 && Math.abs(z) < 2) return EMPTY;
    return r > HOLLOW - 0.5 && x > -14 ? COPPER : null;
  });
  const things = [
    ["bookshelf", -4, -10],
    ["bookshelf", -5, -10],
    ["cartography_table", -6, -9],
    ["barrel[facing=up]", 4, -10],
    ["chest[facing=west]", 10, 3],
    ["barrel[facing=up]", 10, 2],
    ["red_bed[part=head,facing=north]", 7, 7],
    ["red_bed[part=foot,facing=north]", 7, 8],
  ] as const;
  for (const [what, x, z] of things) b.put(x, 27, z, what);
  for (const [x, y, z] of [
    [4, 28, -10],
    [10, 28, 2],
    [-4, 28, -10],
    [-9, 28, 6],
    [-6, 28, 9],
  ] as const)
    b.put(x, y, z, "lantern");
  b.put(-9, 27, 6, DARK);
  b.put(-6, 27, 9, DARK);
}

export function dome(ctx: BuildContext): void {
  const b = brush(ctx);
  b.paint(disc(LEVEL, [LOFT, LOFT + 1]), floors);
  b.paint(disc(SHELL, [LOFT + 1, LOFT + 15]), shell);
  brackets(b);
  desk(b);
  opening(b, { side: 1, floor: MIDDLE, rise: LOFT - MIDDLE });
  telescope(b);
  furnish(b);
  glow(b, [LOFT + 1, 46], (x, _, z) => Math.hypot(x, z) < WALK);
  stand(ctx, [
    ["dial-1", 13, 27, -9],
    ["dial-2", 15, 27, 0],
    ["dial-3", 13, 27, 9],
    ["guard", 8, 27, -14],
    ["guard", 8, 27, 14],
    ["guard", -15, 27, 0],
  ]);
}
