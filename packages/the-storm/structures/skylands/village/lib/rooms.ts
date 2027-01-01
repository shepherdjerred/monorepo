/**
 * Places furniture against the walls of a plan. Every piece keeps the cell in
 * front of it free, and no piece may cut the floor in two, so a villager can
 * walk from the door to every bed and workstation.
 */
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { BEHIND, type Cell, keyOf, OUT, Sheet, SIDES } from "./frame.ts";
import type { House } from "./house.ts";

/** A spot on a wall: `u` along it, `v` up, `out` into the room from 0. */
export type Spot = {
  house: House;
  cell: (u: number, v: number, out: number) => Cell;
  /** The way into the room. */
  dir: Dir;
  along: Dir;
};

export type Piece = {
  name: string;
  /** Cells along the wall, and out from it. */
  size: readonly [w: number, d: number];
  /** Stands higher than a window sill, so no window goes behind it. */
  tall?: boolean;
  /** Where along the wall to look first. */
  where?: "middle" | "corner";
  draw: (spot: Spot) => void;
};

export type Wish = {
  sides?: readonly Dir[];
  /** Index of the volume the piece belongs in. */
  room?: number;
};

const ANY: readonly Dir[] = ["back", "left", "right", "front"];

export class Rooms {
  /** Floor that must stay free: the doorway and the front of every piece. */
  private readonly open = new Set<string>();

  constructor(readonly house: House) {
    const { x, z } = house.door;
    this.open.add(keyOf(x, z - 1));
    this.open.add(keyOf(x, z - 2));
  }

  isFree(x: number, z: number): boolean {
    return this.house.isRoom(x, z) && !this.house.taken.has(keyOf(x, z));
  }

  /** Places a piece, or throws: a missing bed is a fault in the plan. */
  add(piece: Piece, wish: Wish = {}): void {
    if (!this.tryAdd(piece, wish)) throw new Error(`No room for ${piece.name}`);
  }

  tryAdd(piece: Piece, wish: Wish = {}): boolean {
    for (const dir of wish.sides ?? ANY)
      for (const sheet of this.places(piece, dir))
        if (this.fits(piece, sheet, wish.room)) {
          this.claim(piece, sheet);
          piece.draw(spotOn(this.house, sheet));
          return true;
        }
    return false;
  }

  /** Every start along the walls behind which `dir` lies, best first. */
  private places(piece: Piece, dir: Dir): Sheet[] {
    const { house } = this;
    const [dx, dz] = OUT[dir];
    const sheets = house
      .cells((x, z) => house.isRoom(x, z) && house.isWall(x + dx, z + dz))
      .map(([x, z]) => new Sheet([x, house.floor, z], BEHIND[dir]));
    const middle = (sheet: Sheet): number => {
      const [x, , z] = sheet.at((piece.size[0] - 1) / 2, 0, 0);
      return Math.hypot(x - house.door.x, z) - Math.abs(OUT[dir][0] * x);
    };
    const sign = piece.where === "middle" ? 1 : -1;
    return sheets.toSorted((a, b) => sign * (middle(a) - middle(b)));
  }

  private footprint(piece: Piece, sheet: Sheet): string[] {
    const [w, d] = piece.size;
    return Array.from({ length: w * d }, (_, i) => {
      const [x, , z] = sheet.at(i % w, 0, Math.floor(i / w));
      return keyOf(x, z);
    });
  }

  private front(piece: Piece, sheet: Sheet): string[] {
    return Array.from({ length: piece.size[0] }, (_, u) => {
      const [x, , z] = sheet.at(u, 0, piece.size[1]);
      return keyOf(x, z);
    });
  }

  private fits(piece: Piece, sheet: Sheet, room?: number): boolean {
    const { house } = this;
    for (let u = 0; u < piece.size[0]; u += 1) {
      const [wx, , wz] = sheet.at(u, 0, -1);
      if (!house.isWall(wx, wz) || house.solid.has(keyOf(wx, wz))) return false;
      if (wx === house.door.x && wz === house.door.z) return false;
    }
    const cells = this.footprint(piece, sheet);
    const clear = cells.every((key) => {
      const [x = 0, z = 0] = key.split(",").map(Number);
      // Under a low roof only low things fit.
      if (house.ceiling(x, z) < house.floor + (piece.tall === true ? 3 : 2))
        return false;
      const inRoom = room === undefined || house.roomOf(x, z) === room;
      return inRoom && this.isFree(x, z) && !this.open.has(key);
    });
    const front = this.front(piece, sheet);
    const access = front.some((key) => {
      const [x = 0, z = 0] = key.split(",").map(Number);
      return this.isFree(x, z);
    });
    return clear && access && this.staysWhole(new Set(cells));
  }

  /** True while every free cell can still be walked to from the door. */
  private staysWhole(without: ReadonlySet<string>): boolean {
    const free = this.house
      .cells((x, z) => this.isFree(x, z))
      .map((c) => keyOf(...c))
      .filter((key) => !without.has(key));
    const all = new Set(free);
    const seen = new Set<string>();
    const queue = [keyOf(this.house.door.x, this.house.door.z - 1)];
    for (const key of queue) {
      if (!all.has(key) || seen.has(key)) continue;
      seen.add(key);
      const [x = 0, z = 0] = key.split(",").map(Number);
      for (const side of SIDES) {
        const [dx, dz] = OUT[side];
        queue.push(keyOf(x + dx, z + dz));
      }
    }
    return seen.size === all.size;
  }

  private claim(piece: Piece, sheet: Sheet): void {
    for (const key of this.footprint(piece, sheet)) this.house.taken.add(key);
    const middle = Math.floor((piece.size[0] - 1) / 2);
    const front = this.front(piece, sheet);
    this.open.add(front[middle] ?? "");
    if (piece.tall === true)
      for (let u = 0; u < piece.size[0]; u += 1) {
        const [x, , z] = sheet.at(u, 0, -1);
        this.house.solid.add(keyOf(x, z));
      }
  }

  /** Stands something in the open, as near a point as it will go. */
  island(
    near: readonly [x: number, z: number],
    size: readonly [w: number, d: number],
  ): Cell | null {
    const { house } = this;
    const [w, d] = size;
    const spots = house
      .cells((x, z) => this.isFree(x, z))
      .toSorted(
        (a, b) =>
          Math.hypot(a[0] - near[0], a[1] - near[1]) -
          Math.hypot(b[0] - near[0], b[1] - near[1]),
      );
    for (const [x, z] of spots) {
      const cells = house
        .cells((a, b) => a >= x && a < x + w && b >= z && b < z + d)
        .map((c) => keyOf(...c));
      const clear = cells.every((key) => {
        const [a = 0, b = 0] = key.split(",").map(Number);
        return this.isFree(a, b) && !this.open.has(key);
      });
      if (!clear || !this.staysWhole(new Set(cells))) continue;
      for (const key of cells) house.taken.add(key);
      return [x, house.floor, z];
    }
    return null;
  }

  /** A rug over the free floor of a rectangle. */
  rug(plot: readonly [x0: number, z0: number, x1: number, z1: number]): void {
    const { house } = this;
    const [x0, z0, x1, z1] = plot;
    const [edge, middle] = house.palette.rug;
    for (let x = x0; x <= x1; x += 1)
      for (let z = z0; z <= z1; z += 1) {
        if (!this.isFree(x, z)) continue;
        const rim = x === x0 || x === x1 || z === z0 || z === z1;
        const colour = rim ? edge : middle;
        house.ctx.set(x, house.floor, z, `${colour}_carpet`);
      }
  }
}

function spotOn(house: House, sheet: Sheet): Spot {
  return {
    house,
    cell: (u, v, out) => sheet.at(u, v, out),
    dir: sheet.dir,
    along: sheet.along,
  };
}
