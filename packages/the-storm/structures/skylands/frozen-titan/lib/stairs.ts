/** Stairs two lanes wide, with a flat landing at every turn. */
import { dig } from "./cut.ts";
import type { Forge, Point, Reach } from "./form.ts";

export type Facing = "north" | "south" | "east" | "west";

const WAYS: Record<Facing, readonly [dx: number, dz: number]> = {
  north: [0, -1],
  south: [0, 1],
  east: [1, 0],
  west: [-1, 0],
};

/** What a stair is made of: `stone` has to have stairs of the same name. */
export type Make = { tread: string; stone: string; tall: number };

export type Flight = {
  /** The lowest tread; the other lanes lie toward +x or +z. */
  at: Point;
  face: Facing;
  rise: number;
  wide?: number;
  /** Stone down to this height under each tread. One block when absent. */
  base?: number;
};

/** One straight flight. Its top tread is level with the floor it reaches. */
export function flight(f: Forge, make: Make, run: Flight): void {
  const [dx, dz] = WAYS[run.face];
  const more = (run.wide ?? 2) - 1;
  for (let i = 0; i < run.rise; i += 1) {
    const [x, y, z] = [run.at[0] + dx * i, run.at[1] + i, run.at[2] + dz * i];
    const xs: Reach = dx === 0 ? [x, x + more] : [x, x];
    const zs: Reach = dx === 0 ? [z, z] : [z, z + more];
    dig(f, xs, [y + 1, y + make.tall], zs);
    f.box(xs, [Math.min(run.base ?? y - 1, y - 1), y - 1], zs, make.stone);
    f.box(xs, [y, y], zs, `${make.tread}[facing=${run.face},half=bottom]`);
  }
}

export type Landing = {
  xs: Reach;
  zs: Reach;
  /** Height of the feet. */
  y: number;
  /** Stone down to this height. One block when absent. */
  base?: number;
};

/** A flat landing. */
export function landing(f: Forge, make: Make, spot: Landing): void {
  const { xs, zs, y } = spot;
  dig(f, xs, [y, y + make.tall - 1], zs);
  f.box(xs, [Math.min(spot.base ?? y - 1, y - 1), y - 1], zs, make.stone);
}

/** Corners of a stairwell, in the order in which the stair climbs them. */
const CORNERS = ["southeast", "southwest", "northwest", "northeast"] as const;
export type Corner = (typeof CORNERS)[number];

const TURNS: Record<Corner, { first: Point; face: Facing; rise: number }> = {
  southeast: { first: [4, 0, 4], face: "west", rise: 3 },
  southwest: { first: [0, 0, 3], face: "north", rise: 2 },
  northwest: { first: [2, 0, 0], face: "east", rise: 3 },
  northeast: { first: [5, 0, 2], face: "south", rise: 2 },
};

/** Stone fills the space under the first landings, where nobody can stand. */
const LOW = 5;

export type Well = {
  /** The low corner of the well, at the height of the lowest floor. */
  at: Point;
  from: Corner;
  flights: number;
};

/**
 * A stair round a bone, in a well of 7 by 6 cells. Ten blocks up for every
 * turn, so that the next flight is always in sight above the last one.
 */
export function boneStair(f: Forge, make: Make, well: Well): void {
  const { from, flights } = well;
  const [x, y, z] = well.at;
  let feet = y;
  const start = CORNERS.indexOf(from);
  const rest = (corner: Corner) => {
    const [east, south] = [corner.endsWith("east"), corner.startsWith("south")];
    const [cx, cz] = [x + (east ? 5 : 0), z + (south ? 4 : 0)];
    const base = feet - y <= LOW ? y - 1 : feet - 1;
    landing(f, make, { xs: [cx, cx + 1], zs: [cz, cz + 1], y: feet, base });
  };
  rest(from);
  for (let i = 0; i < flights; i += 1) {
    const { first, face, rise } = TURNS[CORNERS[(start + i) % 4] ?? from];
    const at: Point = [x + first[0], feet, z + first[2]];
    const low = feet - y < LOW;
    flight(f, make, { at, face, rise, ...(low ? { base: y - 1 } : {}) });
    feet += rise;
    rest(CORNERS[(start + i + 1) % 4] ?? from);
  }
  for (let h = y; h < feet; h += 1)
    f.box(
      [x + 2, x + 4],
      [h, h],
      [z + 2, z + 3],
      (h - y) % 5 === 2 ? "sea_lantern" : "bone_block",
    );
}
