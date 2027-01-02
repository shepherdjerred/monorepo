/** The plinth with its terrace and front stair, and the lower drum. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { brush, disc, EMPTY, offBeat, type Brush } from "./paint.ts";
import {
  BULB,
  CUT,
  DRUM,
  glow,
  HALL,
  masonry,
  MIDDLE,
  PALE,
  ROOM,
  rubble,
} from "./stuff.ts";
import { hall } from "./hall.ts";
import { stand } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { vault } from "./vault.ts";
import { kerb, well } from "./well.ts";

const EDGE = 20.4;

function plinth(b: Brush): void {
  b.paint(disc(EDGE, [-8, HALL]), (c) => {
    const pier = offBeat(c.bearing, 30, 15) < 4.5;
    const face = pier || c.y > 3 || c.y < 1 ? EDGE : EDGE - 1;
    if (c.r > face) return null;
    if (c.y === HALL) return paving(c.r, c.bearing);
    return c.y === 4 && c.r > 18 ? PALE : rubble(b, c);
  });
  b.paint(disc(EDGE, [HALL + 1, HALL + 2]), ({ y, r, bearing }) => {
    if (r > EDGE || r < EDGE - 1.2) return null;
    const post = offBeat(bearing, 30, 15) < 4.5;
    if (y === HALL + 1) return post ? PALE : "sandstone_wall";
    return post ? "smooth_sandstone_slab[type=bottom]" : null;
  });
}

function paving(r: number, bearing: number): string {
  if (Math.abs(r - 16.5) < 0.6) return offBeat(bearing, 30) < 2 ? BULB : CUT;
  return r > 18.4 ? PALE : "polished_andesite";
}

/** Six steps cut into the front of the plinth. */
function approach(b: Brush): void {
  b.paint({ x: [-4, 4], y: [0, 9], z: [15, 21] }, ({ x, y, z }) => {
    const tread = 20 - z;
    const wall = Math.abs(x) === 4;
    if (z > 20) return null;
    if (wall) return y <= Math.min(HALL + 1, tread + 2) ? PALE : null;
    if (y < tread) return PALE;
    return y === tread
      ? "smooth_sandstone_stairs[facing=north,half=bottom]"
      : EMPTY;
  });
  for (const x of [-4, 4]) b.put(x, 3, 20, "lantern");
}

/** The wall of the hall, with six windows and the door. */
function drum(b: Brush): void {
  b.paint(disc(DRUM, [HALL + 1, MIDDLE - 1]), (c) => {
    if (c.r >= DRUM || c.r < ROOM) return null;
    const pier = offBeat(c.bearing, 30, 15) < 5;
    if (!pier && c.r > DRUM - 1 && c.y > HALL + 2 && c.y < MIDDLE - 1)
      return null;
    const slit =
      offBeat(c.bearing, 60, 0) < 3.4 &&
      Math.abs(c.bearing) > 40 &&
      Math.abs(c.bearing) < 170;
    if (slit && c.y > 8 && c.y < 13) return "yellow_stained_glass";
    return c.y === HALL + 1 ? "polished_andesite" : masonry(b, c);
  });
  b.paint({ x: [-3, 3], y: [HALL + 1, 11], z: [11, 13] }, ({ x, y, z }) => {
    const wide = y < 10 ? 1 : 0;
    if (Math.abs(x) <= wide && y < 11) return EMPTY;
    return z < 12 ? null : CUT;
  });
  for (const x of [-3, 3]) b.put(x, 9, 14, "waxed_copper_bulb[lit=true]");
}

/** A bench in a copper frame against the back wall, out of the wind. */
function bench(b: Brush): void {
  b.paint({ x: [-3, 3], y: [HALL + 1, 12], z: [-13, -13] }, ({ x, y }) => {
    if (y === 12 || Math.abs(x) === 3) return CUT;
    return y === HALL + 1
      ? "smooth_sandstone_stairs[facing=south,half=bottom]"
      : null;
  });
  b.put(0, 11, -13, "lantern[hanging=true]");
}

/** Small instruments on the terrace: a sundial and a stone quadrant. */
function instruments(b: Brush): void {
  const [dx, dz] = [12, 11];
  b.paint(
    { x: [dx - 2, dx + 2], y: [6, 6], z: [dz - 2, dz + 2] },
    ({ x, z }) => {
      const d = Math.hypot(x - dx, z - dz);
      if (d > 2.3) return null;
      return d > 1.5 ? PALE : "calcite";
    },
  );
  for (let i = 0; i < 3; i += 1) b.put(dx, 7, dz - 1 + i, CUT);
  b.put(dx, 8, dz - 1, CUT);
  b.put(dx, 8, dz, `${CUT}_stairs[facing=north,half=bottom]`);
  b.paint({ x: [-14, -8], y: [6, 12], z: [11, 11] }, ({ x, y }) => {
    const d = Math.hypot(x + 14, y - 12);
    if (d > 6.4 || y < 6) return null;
    return x === -14 || d > 4.9 ? PALE : null;
  });
}

export function base(ctx: BuildContext): void {
  const b = brush(ctx);
  plinth(b);
  vault(b);
  drum(b);
  hall(b);
  well(b);
  kerb(b);
  approach(b);
  instruments(b);
  bench(b);
  glow(b, [1, 9]);
  stand(ctx, [["start", 0, 6, 8]]);
}
