/**
 * A winding tower over a shaft with two levels. On the upper one the crew ate;
 * on the lower they found the iron, and then the roof came in on the far end.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  cutCopper,
  lantern,
  mastLadder,
  platform,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { CHAIN, dig, faceRock, POST, roofLamp, timberSet } from "./rock.ts";

/** Where a miner's feet are on each level. */
const UPPER = -9;
const LOWER = -19;

function cuttings(ctx: BuildContext): void {
  dig(ctx, [-1, LOWER, -1, 1, -1, 1]);
  // Upper level: a short gallery each way, and the mess room to the east.
  dig(ctx, [-8, UPPER, -1, 9, UPPER + 2, 1]);
  dig(
    ctx,
    [4, UPPER, -4, 9, UPPER + 3, 4],
    (x, _y, z) => Math.hypot((x - 6.5) / 3, z / 4.4) < 1.05,
  );
  // Lower level: the stope where the iron was.
  dig(ctx, [-9, LOWER, -7, 3, LOWER + 6, 7], (x, y, z) => {
    const up = (y - LOWER) / 6.4;
    return ((x + 4) / 5.2) ** 2 + (z / 6.6) ** 2 + up ** 2 < 1;
  });
  dig(ctx, [1, LOWER, -1, 8, LOWER + 2, 1]);
}

function tower(ctx: BuildContext): void {
  platform(
    ctx,
    { x: -4, y: -1, z: -4, w: 9, d: 9 },
    {
      deck: "spruce_planks",
      rail: "spruce_fence",
      open: (x, z) => z === 4 && Math.abs(x) < 2,
    },
  );
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      beam(ctx, [sx * 4, 0, sz * 4], [sx * 2, 7, sz * 2], POST);
      ctx.fill(
        { x: sx * 4, y: -4, z: sz * 4, w: 1, h: 3, d: 1 },
        "stone_bricks",
      );
    }
  for (const s of [-2, 2]) {
    beam(ctx, [-2, 7, s], [2, 7, s], "stripped_dark_oak_log");
    beam(ctx, [s, 7, -2], [s, 7, 2], "stripped_dark_oak_log");
  }
  beam(ctx, [0, 7, -1], [0, 7, 1], "stripped_dark_oak_log");
  // The winding wheel is a porthole that lost its ship.
  porthole(ctx, [0, 6, 2], "z");
  ctx.fill({ x: 0, y: 7, z: 2, w: 1, h: 1, d: 1 }, "waxed_cut_copper");
  const roof = cutCopper("waxed_oxidized");
  ctx.fill(
    { x: -3, y: 8, z: -3, w: 7, h: 1, d: 7 },
    `${roof.full}_slab[type=bottom]`,
  );
  ctx.fill({ x: -2, y: 8, z: -2, w: 5, h: 1, d: 5 }, roof.full);
  ctx.fill(
    { x: -1, y: 9, z: -1, w: 3, h: 1, d: 3 },
    `${roof.full}_slab[type=bottom]`,
  );
  // The bucket, on its chain beside the ladder.
  for (let y = 6; y > 2; y -= 1) ctx.set(1, y, 1, ctx.mat.axis(CHAIN, "y"));
  ctx.set(1, 7, 1, "stripped_dark_oak_log[axis=x]");
  ctx.set(1, 2, 1, "cauldron");
  lantern(ctx, [-1, 6, 2], true);
  lantern(ctx, [0, 6, -1], true);
  // Spoil and tools by the gate.
  ctx.fill({ x: -7, y: 0, z: 2, w: 3, h: 1, d: 3 }, "cobblestone");
  ctx.fill({ x: -7, y: -3, z: 2, w: 3, h: 3, d: 3 }, "cobblestone");
  ctx.set(-6, 1, 3, "cobblestone");
  ctx.set(-7, 1, 3, "cobblestone_slab[type=bottom]");
  ctx.set(-5, 0, 4, ctx.KEEP);
  ctx.fill({ x: 5, y: -3, z: 1, w: 1, h: 3, d: 2 }, "stone_bricks");
  ctx.set(5, 0, 1, "stripped_spruce_log[axis=z]");
  ctx.set(5, 0, 2, "stripped_spruce_log[axis=z]");
}

/** Floors that stop a fall at each level, and the ladders between them. */
function ladders(ctx: BuildContext): void {
  ctx.fill({ x: -1, y: UPPER - 1, z: -1, w: 3, h: 1, d: 3 }, "spruce_planks");
  mastLadder(ctx, { x: 0, z: 0, top: -1, bottom: UPPER }, POST);
  mastLadder(ctx, { x: -1, z: 0, top: UPPER - 1, bottom: LOWER }, POST);
}

function messRoom(ctx: BuildContext): void {
  timberSet(ctx, [3, UPPER, 0], "z");
  timberSet(ctx, [-3, UPPER, 0], "z");
  timberSet(ctx, [-7, UPPER, 0], "z");
  roofLamp(ctx, 6, UPPER + 3, 0);
  roofLamp(ctx, -5, UPPER + 2, 0);
  ctx.set(7, UPPER, -1, "spruce_fence");
  ctx.set(7, UPPER + 1, -1, "spruce_pressure_plate");
  ctx.set(7, UPPER, 0, "spruce_stairs[facing=south]");
  ctx.set(6, UPPER, -3, "smoker[facing=south,lit=false]");
  ctx.set(7, UPPER, -3, "crafting_table");
  ctx.set(6, UPPER, 3, "red_bed[facing=east,part=foot]");
  ctx.set(7, UPPER, 3, "red_bed[facing=east,part=head]");
  ctx.fill({ x: -8, y: UPPER, z: 1, w: 1, h: 1, d: 1 }, "cobblestone");
}

function stope(ctx: BuildContext): void {
  // A pillar of ore they left to hold the roof up.
  ctx.fill({ x: -6, y: LOWER, z: -1, w: 2, h: 5, d: 2 }, "deepslate");
  ctx.set(-5, LOWER + 1, 0, "deepslate_iron_ore");
  ctx.set(-6, LOWER + 2, 0, "deepslate_iron_ore");
  ctx.set(-5, LOWER + 2, -1, "deepslate_iron_ore");
  roofLamp(ctx, -3, LOWER + 4, 3);
  roofLamp(ctx, -4, LOWER + 4, -4);
  for (let x = 1; x <= 6; x += 1) ctx.set(x, LOWER, 0, "rail[shape=east_west]");
  timberSet(ctx, [3, LOWER, 0], "z");
  ctx.set(4, LOWER + 2, 0, "stripped_dark_oak_log[axis=x]");
  lantern(ctx, [4, LOWER + 1, 0], true);
  // The fall at the end of the haulage way, with a strongbox behind it.
  ctx.fill({ x: 7, y: LOWER, z: -1, w: 1, h: 3, d: 3 }, "cobbled_deepslate");
  ctx.set(7, LOWER + 1, 0, "cobbled_deepslate_slab[type=bottom]");
  ctx.set(6, LOWER, 1, "cobbled_deepslate");
  ctx.set(6, LOWER, -1, "cobbled_deepslate_stairs[facing=east]");
  ctx.set(8, LOWER, 0, "chest[facing=west,type=single]");
  ctx.set(-7, LOWER, 2, "barrel[facing=up]");
}

export function shaftMine(ctx: BuildContext): void {
  cuttings(ctx);
  ladders(ctx);
  faceRock(ctx, 9);
  messRoom(ctx);
  stope(ctx);
  tower(ctx);
  ctx.set(0, -1, 0, "ladder[facing=south]");
}
