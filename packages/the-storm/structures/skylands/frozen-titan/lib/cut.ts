/** Tools for the rooms: cutting and closing. */
import {
  cells,
  each,
  type Forge,
  type Limb,
  type Point,
  type Reach,
} from "./form.ts";
import { steel } from "./plate.ts";

const SIDES: readonly Point[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** Cuts a box, and closes it with steel where it would break the skin. */
export function dig(f: Forge, xs: Reach, ys: Reach, zs: Reach): void {
  cells(xs, ys, zs, (at) => {
    f.set(at, f.ctx.AIR);
    patch(f, at);
  });
}

function patch(f: Forge, [x, y, z]: Point): void {
  for (const [dx, dy, dz] of SIDES) {
    const next: Point = [x + dx, y + dy, z + dz];
    if (f.bare(next)) f.set(next, steel(f, next));
  }
}

export type Skin = {
  wall: (at: Point) => string;
  floor: (x: number, z: number) => string;
  ceiling: (x: number, z: number) => string;
};

/** A rounded room: lined walls, a floor below `from` and a ceiling on top. */
export function chamber(f: Forge, shape: Limb, skin: Skin): void {
  const low = Math.round(shape.from[1]);
  const high = Math.round(shape.to[1]);
  const lining: Limb = {
    ...shape,
    size: (along, length) => {
      const [wide, thick] = shape.size(along, length);
      return [wide + 1.1, thick + 1.1];
    },
  };
  each(lining, ({ at }) => {
    f.set(at, skin.wall(at));
    patch(f, at);
  });
  each(shape, ({ at }) => {
    const [x, y, z] = at;
    f.set(at, f.ctx.AIR);
    patch(f, at);
    if (y === low) f.set([x, y - 1, z], skin.floor(x, z));
    if (y === high) f.set([x, y + 1, z], skin.ceiling(x, z));
  });
}
