/** What the squares and farms share: paving, lamps, seats and quarter turns. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { OUT } from "./frame.ts";
import type { Palette } from "./style.ts";

export type Place = { ctx: BuildContext; palette: Palette };
export type Column = readonly [x: number, z: number];

/** Cells of a disc around the origin, with their distance from it. */
export function disc(radius: number): [x: number, z: number, r: number][] {
  const found: [number, number, number][] = [];
  const reach = Math.ceil(radius);
  for (let x = -reach; x <= reach; x += 1)
    for (let z = -reach; z <= reach; z += 1) {
      const r = Math.hypot(x, z);
      if (r <= radius) found.push([x, z, r]);
    }
  return found;
}

/** A column repeated by quarter turns, with the way out from the middle. */
export function turns([x, z]: Column): [x: number, z: number, out: Dir][] {
  return [
    [x, z, "front"],
    [-z, x, "left"],
    [-x, -z, "back"],
    [z, -x, "right"],
  ];
}

/** Paves the square. The rim is worn away, so paths and ground run into it. */
export function pave(
  { ctx, palette }: Place,
  pattern: (x: number, z: number, r: number) => Material,
): void {
  for (const [x, z, r] of disc(8.7)) {
    if (r > 7.3 && ctx.noise(x, z, { scale: 2, salt: 31 }) > 0.55) continue;
    ctx.set(x, -1, z, pattern(x, z, r));
    ctx.set(x, -2, z, palette.base);
    ctx.set(x, -3, z, palette.base);
  }
}

export const LAMP = "waxed_copper_lantern[hanging=false]";
export const HUNG = "waxed_copper_lantern[hanging=true]";

/** A post from `y` up, one block to a level. */
export function pillar(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  blocks: readonly Material[],
): void {
  for (const [i, block] of blocks.entries()) ctx.set(x, y + i, z, block);
}

/** A bench for two, with its back to `away`. */
export function bench({ ctx, palette }: Place, at: Column, away: Dir): void {
  const seat = ctx.mat.stairs(palette.stairs, { ascend: away });
  const [dx, dz] = OUT[away];
  ctx.set(at[0], 0, at[1], seat);
  ctx.set(at[0] + Math.abs(dz), 0, at[1] + Math.abs(dx), seat);
}

/** A ring of walling around still water, too high to fall over. */
export function basin(
  { ctx, palette }: Place,
  inside: (x: number, z: number) => boolean,
  rim: Material,
): void {
  for (const [x, z] of disc(6)) {
    if (!inside(x, z)) continue;
    const edge = Object.values(OUT).some(([dx, dz]) => !inside(x + dx, z + dz));
    ctx.set(x, -3, z, palette.base);
    ctx.set(x, -2, z, edge ? palette.base : "water");
    ctx.set(x, -1, z, edge ? palette.base : "water");
    ctx.set(x, 0, z, edge ? rim : ctx.AIR);
  }
}

/** A stone beam on two posts with the village bell under it. */
export function bellFrame(
  { ctx, palette }: Place,
  at: Column,
  blocks: readonly Material[],
): void {
  const [x, z] = at;
  const top = blocks.length;
  for (const dx of [-2, 2]) {
    ctx.set(x + dx, -1, z, palette.base);
    pillar(ctx, [x + dx, 0, z], blocks);
  }
  for (let dx = -2; dx <= 2; dx += 1)
    ctx.set(x + dx, top, z, ctx.mat.axis(palette.beam, "x"));
  ctx.set(x, top - 1, z, BELL);
}

export const BELL = "bell[attachment=ceiling,facing=south]";
