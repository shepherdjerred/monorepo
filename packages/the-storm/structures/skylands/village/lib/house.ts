/** The plan of a building: which cells are wall, room and roof, and what is taken. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { keyOf, OUT, Sheet, SIDES } from "./frame.ts";
import type { Plot, Roof } from "./roofs.ts";
import type { Palette, Style } from "./style.ts";

export type Volume = {
  plot: Plot;
  roof: Roof;
  /** The axis of the ridge, when the roof has one. */
  ridge?: "x" | "z";
  /** The high side of a single slope. */
  lean?: Dir;
  /** Cut the corners to an octagon. */
  round?: boolean;
  /** A porch: a roof on posts, with no walls. */
  open?: boolean;
  /** Only a roof, over walls that other volumes provide. */
  crown?: boolean;
};

/** A stretch of straight wall, and the sheet along its inner face. */
/** Clear height of the walls: the beam under the eaves sits at this level. */
export const WALL = 4;

export type Run = { sheet: Sheet; length: number };
export type Opening = { sheet: Sheet; u: number };

const BESIDE = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const AROUND = [...BESIDE, [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

function covers(volume: Volume, x: number, z: number): boolean {
  const [x0, z0, x1, z1] = volume.plot;
  if (x < x0 || x > x1 || z < z0 || z > z1) return false;
  if (volume.round !== true) return true;
  const dx = Math.abs(x - (x0 + x1) / 2);
  const dz = Math.abs(z - (z0 + z1) / 2);
  return dx + dz <= ((x1 - x0) / 2) * 1.45;
}

export class House {
  readonly palette: Palette;
  readonly floor: number;
  /** Where the front door stands. */
  readonly door: { x: number; z: number };
  /** Columns that must stay whole: chimneys and tall furniture. */
  readonly solid = new Set<string>();
  /** Rooms with something standing on the floor. */
  readonly taken = new Set<string>();

  constructor(
    readonly ctx: BuildContext,
    readonly style: Style,
    readonly volumes: readonly Volume[],
    door = 0,
  ) {
    this.palette = style.palette;
    this.floor = style.floor;
    this.door = { x: door, z: this.frontAt(door) };
  }

  private frontAt(x: number): number {
    for (let z = 12; z > -12; z -= 1) if (this.isWall(x, z)) return z;
    throw new Error(`No wall for a door at x ${x.toString()}`);
  }

  /** Inside the outline of any walled volume. */
  has(x: number, z: number): boolean {
    return this.volumes.some(
      (v) => v.open !== true && v.crown !== true && covers(v, x, z),
    );
  }

  /** On the outline itself: posts and plinth. */
  isRim(x: number, z: number): boolean {
    return (
      this.has(x, z) && BESIDE.some(([dx, dz]) => !this.has(x + dx, z + dz))
    );
  }

  isWall(x: number, z: number): boolean {
    if (this.style.relief === 0) return this.isRim(x, z);
    return (
      this.has(x, z) &&
      !this.isRim(x, z) &&
      AROUND.some(([dx, dz]) => this.isRim(x + dx, z + dz))
    );
  }

  isRoom(x: number, z: number): boolean {
    return this.has(x, z) && !this.isRim(x, z) && !this.isWall(x, z);
  }

  /** Index of the volume a room cell belongs to; the first one wins. */
  roomOf(x: number, z: number): number {
    return this.volumes.findIndex(
      (v) => v.open !== true && v.crown !== true && covers(v, x, z),
    );
  }

  /** The roof that shows at a real point; porches have their own. */
  roofAt(px: number, pz: number): { roof: Roof; top: number } | null {
    let best: { roof: Roof; top: number } | null = null;
    for (const { roof, open } of this.volumes) {
      if (open === true) continue;
      const top = roof.height(px, pz);
      if (top > (best?.top ?? -Infinity)) best = { roof, top };
    }
    return best;
  }

  /** Underside of the roof over the middle of a cell. */
  ceiling(x: number, z: number): number {
    const found = this.roofAt(x + 0.5, z + 0.5);
    return found === null ? -Infinity : found.top - found.roof.thick;
  }

  /** Highest point of the roof. */
  get top(): number {
    let top = 0;
    for (let x = -10; x <= 10; x += 1)
      for (let z = -10; z <= 10; z += 1)
        top = Math.max(top, this.roofAt(x + 0.5, z + 0.5)?.top ?? 0);
    return top;
  }

  /** The middle of the first room, where the floor is widest. */
  get heart(): readonly [x: number, z: number] {
    const cells = this.cells(
      (x, z) => this.isRoom(x, z) && this.roomOf(x, z) === 0,
    );
    const mean = (i: 0 | 1): number =>
      cells.reduce((sum, cell) => sum + cell[i], 0) / cells.length;
    return [mean(0), mean(1)];
  }

  isEmpty(x: number, y: number, z: number): boolean {
    const state = this.ctx.get(x, y, z);
    return state === this.ctx.KEEP || state === this.ctx.AIR;
  }

  put(cell: readonly [number, number, number], material: Material): void {
    this.ctx.set(...cell, material);
  }

  /** Every cell of the plan accepted by `test`. */
  cells(test: (x: number, z: number) => boolean): [x: number, z: number][] {
    const found: [number, number][] = [];
    for (let x = -10; x <= 10; x += 1)
      for (let z = -10; z <= 10; z += 1) if (test(x, z)) found.push([x, z]);
    return found;
  }

  /** Straight stretches of outer wall, as sheets at floor height. */
  runs(): Run[] {
    return SIDES.flatMap((dir) => this.runsFacing(dir));
  }

  private facesOut(x: number, z: number, dir: Dir): boolean {
    const [dx, dz] = OUT[dir];
    const edge = this.style.relief + 1;
    return this.isWall(x, z) && !this.has(x + dx * edge, z + dz * edge);
  }

  private runsFacing(dir: Dir): Run[] {
    const faces = new Set(
      this.cells((x, z) => this.facesOut(x, z, dir)).map((c) => keyOf(...c)),
    );
    const runs: Run[] = [];
    for (const key of faces) {
      const [x = 0, z = 0] = key.split(",").map(Number);
      const sheet = new Sheet([x, this.floor, z], dir);
      const [bx, , bz] = sheet.at(-1, 0, 0);
      if (faces.has(keyOf(bx, bz))) continue;
      let length = 1;
      for (;;) {
        const [nx, , nz] = sheet.at(length, 0, 0);
        if (!faces.has(keyOf(nx, nz))) break;
        length += 1;
      }
      runs.push({ sheet, length });
    }
    return runs;
  }
}

/** Middles of evenly spread bays, and the posts between them. */
export function bays(length: number): { windows: number[]; posts: number[] } {
  const count = Math.max(1, Math.round(length / 4));
  const step = length / count;
  return {
    windows: Array.from({ length: count }, (_, i) =>
      Math.floor((i + 0.5) * step),
    ),
    posts: Array.from({ length: count - 1 }, (_, i) =>
      Math.floor((i + 1) * step - 0.01),
    ),
  };
}
