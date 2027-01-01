/** An ice sled as long as a ship. Its sail is still set, and it still leans. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  CLOTH,
  DARK,
  deadFire,
  drift,
  POST,
  spike,
  tent,
  WOOD,
} from "./ice.ts";

/** Half width of the deck at `x`; the bow is to the right. */
const beamAt = (x: number): number =>
  x > 3 ? Math.max(0, 2 - Math.floor((x - 2) / 2)) : 2;

function hull(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-8, 0, -2, 7, 0, 2])) {
    const half = beamAt(x);
    if (Math.abs(z) > half) continue;
    ctx.set(x, 2, z, x % 4 === 0 ? "dark_oak_planks" : WOOD);
    const edge = Math.abs(z) === half;
    if (edge) ctx.set(x, 3, z, x < -3 ? WOOD : "spruce_fence");
  }
  // Runners, curled up at the bow, and the struts that carry the deck.
  for (const z of [-3, 3]) {
    beam(ctx, [-8, 0, z], [6, 0, z], DARK);
    beam(ctx, [6, 0, z], [8, 2, z], DARK);
    for (const x of [-7, -2, 3]) {
      ctx.set(x, 1, z, `${POST}[axis=y]`);
      ctx.set(x, 2, z, `${DARK}[axis=z]`);
      beam(ctx, [x, 1, -2], [x, 1, 2], DARK);
    }
  }
  beam(ctx, [7, 2, 0], [9, 3, 0], DARK);
}

function cabin(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-8, 3, -2, -4, 5, 2])) {
    const wall = x === -8 || x === -4 || Math.abs(z) === 2;
    ctx.set(x, y, z, wall ? WOOD : ctx.AIR);
  }
  ctx.fill(
    { x: -9, y: 6, z: -3, w: 7, h: 1, d: 7 },
    "waxed_oxidized_cut_copper_slab[type=bottom]",
  );
  ctx.fill(
    { x: -8, y: 6, z: -2, w: 5, h: 1, d: 5 },
    "waxed_oxidized_cut_copper",
  );
  ctx.fill({ x: -4, y: 3, z: 0, w: 1, h: 2, d: 1 }, ctx.AIR);
  porthole(ctx, [-6, 4, 2], "front");
  porthole(ctx, [-8, 4, 0], "left");
  ctx.set(-7, 3, -1, "blue_bed[facing=west,part=head]");
  ctx.set(-6, 3, -1, "blue_bed[facing=west,part=foot]");
  ctx.set(-7, 3, 1, "chest[facing=east,type=single]");
  ctx.set(-5, 3, -1, "cartography_table");
  ctx.set(-7, 3, 0, "spruce_stairs[facing=west]");
  lantern(ctx, [-5, 5, 1], true);
}

function rig(ctx: BuildContext): void {
  beam(ctx, [0, 2, 0], [0, 8, 0], POST);
  beam(ctx, [0, 8, -5], [0, 8, 5], DARK);
  // The sail fills towards the bow. Two strips have torn out of it.
  for (const [, y, z] of cellsIn([0, 4, -5, 0, 7, 5])) {
    const torn =
      (z === 3 && y < 7) || (z === 4 && y < 6) || (z === -2 && y < 5);
    if (torn) continue;
    const skin = y === 6 ? "waxed_weathered_cut_copper" : CLOTH.full;
    const full = Math.abs(z) < 4;
    if (!full || y === 7) ctx.set(1, y, z, skin);
    if (full) ctx.set(2, y, z, skin);
  }
  for (const z of [-5, 5]) {
    beam(ctx, [0, 4, z], [0, 7, z], "waxed_oxidized_copper_chain");
  }
  ctx.set(1, 8, 0, DARK);
}

function load(ctx: BuildContext): void {
  for (const [x, z, block] of [
    [-3, -1, "barrel[facing=up]"],
    [-2, -1, "hay_block"],
    [3, 0, "barrel[facing=up]"],
    [4, 0, "hay_block"],
  ] as const)
    ctx.set(x, 3, z, block);
  ctx.set(3, 4, 0, "orange_carpet");
  // Steps up to the deck, through a gap in the rail.
  ctx.set(-2, 3, 2, ctx.AIR);
  ctx.set(-1, 3, 2, "spruce_fence_gate[facing=south]");
  ctx.set(-2, 3, 2, "spruce_fence");
  ctx.set(-1, 2, 3, WOOD);
  ctx.set(-1, 1, 4, WOOD);
  ctx.set(-1, 0, 4, WOOD);
  ctx.set(-1, 1, 3, WOOD);
  ctx.set(-1, 2, 4, ctx.AIR);
  ctx.set(-1, 0, 5, "spruce_stairs[facing=north]");
  ctx.set(-1, 1, 4, "spruce_stairs[facing=north]");
  ctx.set(-1, 2, 3, "spruce_stairs[facing=north]");
}

export function iceSled(ctx: BuildContext): void {
  hull(ctx);
  cabin(ctx);
  rig(ctx);
  load(ctx);
  tent(ctx, [6, 0, 6], 3);
  deadFire(ctx, [2, 0, 7]);
  // Ice has closed on the bow and the far runner.
  spike(ctx, [8, 0, -3], [6, 7, -2], 2.3);
  spike(ctx, [4, 0, -6], [3, 5, -5], 1.9);
  spike(ctx, [-5, 0, -6], [-6, 6, -4], 2.3);
  spike(ctx, [-9, 0, 4], [-9, 4, 3], 1.3);
  drift(ctx, [-1, -5], [8, 2], 2);
  drift(ctx, [-7, 4], [2, 1], 1.5);
}
