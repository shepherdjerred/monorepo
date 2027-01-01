/** The middle storey: wall, stairs and windows. The room itself differs. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  brush,
  disc,
  EMPTY,
  offBeat,
  type Brush,
  type Cell,
  type Rule,
} from "./paint.ts";
import {
  COPPER,
  CUT,
  DARK,
  DRUM,
  HALL,
  LOFT,
  masonry,
  MIDDLE,
  PALE,
  ROOM,
} from "./stuff.ts";
import { flight, opening } from "./flight.ts";

export type Room = {
  floor: Rule;
  wall: Rule;
  fit: (b: Brush) => void;
};

/** The round window in the front, set deep, with a copper ring. */
function porthole({ x, y }: Cell): string | null {
  const d = Math.hypot(x, y - 21);
  if (d < 2.5) return "light_blue_stained_glass";
  return d < 3.7 ? COPPER : null;
}

/** A sidereal clock on the right: twelve marks and two hands. */
function clock({ y, z }: Cell): string | null {
  const up = y - 21;
  const d = Math.hypot(z, up);
  if (d > 4.4) return null;
  const angle = (Math.atan2(z, up) * 180) / Math.PI;
  if (d > 3.4)
    return offBeat(angle, 90) < 10 ? "waxed_oxidized_copper" : COPPER;
  const hands = (z === 0 && up >= 0) || (up === 0 && z > 0 && z < 3);
  return hands ? DARK : "calcite";
}

/** A crescent moon on the back, for the side that never sees the sun. */
function moon({ x, y }: Cell): string | null {
  const d = Math.hypot(x, y - 21);
  if (d > 4.4) return null;
  if (d > 3.5) return COPPER;
  return Math.hypot(x - 1.5, y - 22) > 2.6 ? "calcite" : DARK;
}

/** What is set into the recessed wall on each side, or null for masonry. */
function picture(c: Cell): string | null {
  if (c.y <= MIDDLE + 1 || c.y >= LOFT - 1) return null;
  const turn = Math.abs(c.bearing);
  if (turn < 20) return porthole(c);
  if (turn > 155) return moon(c);
  if (Math.abs(c.bearing - 90) < 25) return clock(c);
  const slit = offBeat(c.bearing, 15, 7.5) < 2.6 && c.bearing < -60;
  return slit && turn < 120 && c.y > 17 && c.y < 24
    ? "yellow_stained_glass"
    : null;
}

/** Panels between the piers stand back by one. */
function recessed({ y, bearing }: Cell): boolean {
  return offBeat(bearing, 30, 15) >= 5 && y > MIDDLE + 1 && y < LOFT - 1;
}

/** Piers would cut the larger pictures in two, so they stop beside them. */
function wall(b: Brush, room: Room, c: Cell): string | null {
  const image = picture(c);
  if (c.r >= DRUM - 1)
    return image !== null || recessed(c) ? null : masonry(b, c);
  if (c.r >= ROOM) return image ?? masonry(b, c);
  if (c.r < ROOM - 1) return EMPTY;
  return image?.includes("glass") === true ? EMPTY : room.wall(c);
}

export function storey(ctx: BuildContext, room: Room): void {
  const b = brush(ctx);
  b.paint(disc(DRUM, [MIDDLE, LOFT - 1]), (c) => {
    if (c.r >= DRUM) return null;
    if (c.y > MIDDLE) return wall(b, room, c);
    return c.r < ROOM ? room.floor(c) : CUT;
  });
  b.paint({ x: [-1, 1], y: [MIDDLE, MIDDLE], z: [-1, 1] }, () => PALE);
  opening(b, { side: -1, floor: HALL, rise: MIDDLE - HALL });
  room.fit(b);
  flight(b, { side: 1, floor: MIDDLE, rise: LOFT - MIDDLE });
}
