/**
 * The hall of rings: the floor is the tree's own section, and its middle is a
 * grate over the whole depth of the hollow. Somebody was counting the rings.
 */
import {
  lantern,
  lineCells,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { WOOD, polar, type Timber } from "./timber.ts";

const ring = (r: number): string => {
  if (r < 3.4) return "waxed_copper_grate";
  if (r < 4.4) return "waxed_cut_copper";
  const k = Math.round(r);
  if (k % 4 === 0) return "stripped_dark_oak_wood";
  return k % 2 === 0 ? "pale_oak_planks" : WOOD;
};

/** Top of the first flight: the hole the stair goes down through. */
const inHole = (x: number, z: number): boolean =>
  x >= 0 && x <= 3 && z >= -8 && z <= -6;

function desk({ ctx, mat, fill }: Timber): void {
  fill([6, 0, 1, 6, 0, 3], "pale_oak_planks");
  ctx.set(6, 0, 2, mat.block("lectern", { facing: "west" }));
  ctx.set(6, 1, 1, "white_candle[candles=3,lit=true]");
  ctx.set(7, 0, 4, "barrel[facing=up]");
  ctx.set(7, 1, 4, mat.block("decorated_pot", { facing: "west" }));
  ctx.set(4, 0, 2, mat.stairs("dark_oak_stairs", { ascend: "left" }));
}

/** Pegs in the rings, a line from each to the middle: fifty years apiece. */
function count({ ctx }: Timber): void {
  for (const [k, r] of [5, 7, 9].entries()) {
    const [x, z] = polar(95 + k * 9, r);
    const [a, b] = [Math.round(x), Math.round(z)];
    ctx.set(a, -1, b, "waxed_copper_block");
    ctx.set(a, 0, b, "orange_candle[candles=1,lit=true]");
  }
}

/** Four thin roots grip the grate's rim, each with a lantern on its back. */
function grips({ ctx }: Timber): void {
  for (const b of [45, 135, 225, 315]) {
    const [x0, z0] = polar(b, 5);
    const [x1, z1] = polar(b, 7);
    for (const [x, , z] of lineCells(
      [Math.round(x0), 0, Math.round(z0)],
      [Math.round(x1), 0, Math.round(z1)],
    ))
      if (z > -5 && !inHole(x, z))
        ctx.set(x, 0, z, "pale_oak_slab[type=bottom]");
  }
  for (const x of [-5, 5]) {
    ctx.set(x, 0, 5, "pale_oak_wood");
    lantern(ctx, [x, 1, 5], false);
  }
}

export function hall(t: Timber): void {
  const { ctx, mat, fill } = t;
  for (let x = -15; x <= 15; x += 1)
    for (let z = -15; z <= 18; z += 1) {
      const r = Math.hypot(x, z);
      const door = z > 0 && Math.abs(x) < 3;
      if ((door || r < 14.6) && !inHole(x, z)) ctx.set(x, -1, z, ring(r));
    }
  for (let x = 3; x >= -5; x -= 1)
    for (let z = -8; z <= -6; z += 1)
      ctx.set(x, x - 4, z, mat.stairs("pale_oak_stairs", { ascend: "right" }));
  // Rails on the three sides nobody should walk in from.
  fill([-1, 0, -5, 3, 0, -5], "pale_oak_fence");
  fill([-1, 0, -8, -1, 0, -6], "pale_oak_fence");
  fill([-1, 0, -9, 3, 0, -9], "pale_oak_wood");
  ctx.set(4, 0, -5, "pale_oak_wood");
  lantern(ctx, [4, 1, -5], false);
  grips(t);
  desk(t);
  count(t);
}
