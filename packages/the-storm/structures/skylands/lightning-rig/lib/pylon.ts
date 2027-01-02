/**
 * A lattice pylon. The ladder in the middle climbs to the watch deck, where a
 * storm-chaser keeps a barrel, and above it stands the crown of rods.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { beam } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { BARS, BULB, CHAIN, COPPER, masonry, PATINA, rod } from "./parts.ts";

const DECK = 11;
const SIDES = [-1, 1] as const;

/** How far the legs stand from the middle at this height. */
const spread = (y: number): number => Math.round(5 - (y / DECK) * 2.4);

function leg(ctx: BuildContext, sx: number, sz: number): void {
  const foot = { x: sx * 5 - 1, y: -1, z: sz * 5 - 1, w: 3, h: 2, d: 3 };
  ctx.fill(foot, masonry(ctx));
  ctx.set(sx * 5, 1, sz * 5, "polished_deepslate");
  for (let y = 1; y < DECK; y += 1) {
    const s = spread(y);
    ctx.set(sx * s, y, sz * s, "polished_basalt[axis=y]");
    if (spread(y + 1) === s) continue;
    // Where the leg steps in, corner blocks join the two lengths.
    ctx.set(sx * s, y + 1, sz * s, "polished_deepslate_slab[type=bottom]");
    ctx.set(sx * (s - 1), y, sz * s, "polished_deepslate");
    ctx.set(sx * (s - 1), y, sz * (s - 1), "polished_deepslate");
  }
}

/** Level girders and sagging chains on every face. */
function bracing(ctx: BuildContext): void {
  for (const y of [5, 8]) {
    const s = spread(y);
    for (const side of SIDES)
      for (let a = -s + 1; a < s; a += 1) {
        ctx.set(a, y, side * s, BARS);
        ctx.set(side * s, y, a, BARS);
      }
  }
  for (const side of SIDES)
    for (const a of SIDES) {
      const post = side * spread(6);
      ctx.set(a, 6, post, BARS);
      ctx.set(post, 6, a, BARS);
      ctx.set(a, 7, post, BARS);
      ctx.set(post, 7, a, BARS);
    }
}

function deck(ctx: BuildContext): void {
  const { mat } = ctx;
  ctx.fill({ x: -4, y: DECK, z: -4, w: 9, h: 1, d: 9 }, PATINA.full);
  ctx.fill(
    { x: -3, y: DECK, z: -3, w: 7, h: 1, d: 7 },
    "waxed_oxidized_copper_grate",
  );
  for (const [x, , z] of cellsIn([-4, DECK, -4, 4, DECK, 4])) {
    const rim = Math.max(Math.abs(x), Math.abs(z)) === 4;
    const corner = Math.abs(x) === 4 && Math.abs(z) === 4;
    if (corner) ctx.set(x, DECK + 1, z, "polished_deepslate_wall");
    else if (rim) ctx.set(x, DECK + 1, z, BARS);
  }
  for (const a of SIDES) {
    ctx.set(a * 4, DECK + 2, 4, BULB);
    ctx.set(a * 4, DECK + 2, -4, BULB);
  }
  ctx.set(-3, DECK + 1, -3, mat.block("barrel", { facing: "up" }));
  ctx.set(3, DECK + 1, -3, "water_cauldron[level=3]");
  ctx.set(3, DECK + 1, -2, "grindstone[face=floor,facing=west]");
}

/** The mast: ladder in front, the crown on top. */
function mast(ctx: BuildContext): void {
  ctx.fill({ x: -1, y: 0, z: -1, w: 3, h: 1, d: 2 }, "polished_deepslate");
  ctx.fill({ x: 0, y: 0, z: 0, w: 1, h: 20, d: 1 }, "tuff_bricks");
  ctx.fill({ x: 0, y: 1, z: 1, w: 1, h: DECK, d: 1 }, "ladder[facing=south]");
  ctx.set(0, 0, 1, "ladder[facing=south]");
  ctx.fill({ x: 0, y: DECK + 1, z: 1, w: 1, h: 1, d: 1 }, ctx.AIR);
  // Insulators: collars of pale stone between rings of copper.
  for (const y of [14, 16]) {
    for (const [x, , z] of cellsIn([-1, y, -1, 1, y, 1]))
      if (x !== 0 || z !== 0)
        ctx.set(x, y, z, "polished_diorite_slab[type=top]");
  }
  // The crown: four arms that turn up at the ends, like a candlestick.
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    beam(ctx, [dx, 18, dz], [dx * 4, 18, dz * 4], PATINA.full);
    ctx.set(dx * 4, 19, dz * 4, COPPER.full);
    rod(ctx, [dx * 4, 20, dz * 4], 2);
    ctx.set(dx * 2, 17, dz * 2, ctx.mat.axis(CHAIN, "y"));
    ctx.set(dx * 2, 16, dz * 2, "waxed_copper_lantern[hanging=true]");
    ctx.set(dx, 19, dz, PATINA.full);
    ctx.set(dx, 17, dz, PATINA.full);
  }
  ctx.fill({ x: 0, y: 17, z: 0, w: 1, h: 4, d: 1 }, PATINA.full);
  ctx.set(0, 21, 0, BULB);
  rod(ctx, [0, 22, 0], 2);
}

export function pylon(ctx: BuildContext): void {
  for (const sx of SIDES) for (const sz of SIDES) leg(ctx, sx, sz);
  bracing(ctx);
  deck(ctx);
  mast(ctx);
}
