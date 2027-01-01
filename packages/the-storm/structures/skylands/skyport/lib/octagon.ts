/** The beacon tower's plan: concentric octagons about one centre. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

export const CX = -1;
export const CZ = -19;
/** Height of the gallery deck. */
export const GALLERY = 24;

export function octagon(dx: number, dz: number, r: number): boolean {
  const ax = Math.abs(dx);
  const az = Math.abs(dz);
  return ax <= r && az <= r && ax + az <= Math.ceil(r * 1.5);
}

/** Offsets from the centre of every cell in the octagon of radius `r`. */
export function* octagonCells(
  r: number,
): Generator<readonly [dx: number, dz: number]> {
  for (let dx = -r; dx <= r; dx += 1)
    for (let dz = -r; dz <= r; dz += 1) if (octagon(dx, dz, r)) yield [dx, dz];
}

/** The well inside the tower's walls, seven across with its corners cut. */
export const inWell = (dx: number, dz: number): boolean => {
  const [ax, az] = [Math.abs(dx), Math.abs(dz)];
  return Math.max(ax, az) <= 3 && ax + az < 6;
};

/** Sets a cell by its offset from the tower's centre. */
export function put(
  ctx: BuildContext,
  [dx, y, dz]: readonly [dx: number, y: number, dz: number],
  block: Material,
): void {
  ctx.set(CX + dx, y, CZ + dz, block);
}
