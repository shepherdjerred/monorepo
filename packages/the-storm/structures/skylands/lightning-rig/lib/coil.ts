/**
 * A storm coil over its keeper's den: a squat round house with a door, a stool
 * and a barrel, and the coil rising through the roof.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BARS,
  BULB,
  CHAIN,
  COPPER,
  disc,
  masonry,
  PATINA,
  rod,
  SLATE,
  toroid,
} from "./parts.ts";

const ROOF = 5;

function den(ctx: BuildContext): void {
  const stone = masonry(ctx);
  for (const [x, y, z] of cellsIn([-5, 0, -5, 5, ROOF - 1, 5])) {
    const r = Math.hypot(x, z);
    if (r < 5.4) ctx.set(x, y, z, r > 4.3 ? stone : ctx.AIR);
  }
  disc(ctx, [0, -1, 0], 5.4, "polished_tuff");
  // Eight piers, so the drum has depth from every side.
  for (const [x, z] of [
    [-4, 4],
    [4, 4],
    [-4, -4],
    [4, -4],
  ] as const) {
    ctx.fill({ x, y: 0, z, w: 1, h: ROOF, d: 1 }, "polished_basalt[axis=y]");
    ctx.set(x, ROOF - 1, z, "chiseled_deepslate");
  }
  fitSolid(ctx, {
    bounds: [-6, ROOF, -6, 6, ROOF + 3, 6],
    inside: (x, y, z) => Math.hypot(x - 0.5, z - 0.5) < 6.3 - (y - ROOF) * 1.5,
    kit: SLATE,
  });
  // The door, the porthole at the back, and bars left and right.
  ctx.fill({ x: 0, y: 0, z: 5, w: 1, h: 2, d: 1 }, ctx.AIR);
  ctx.set(0, 0, 5, "waxed_copper_door[facing=north,half=lower]");
  ctx.set(0, 1, 5, "waxed_copper_door[facing=north,half=upper]");
  for (const side of [-1, 1]) {
    ctx.fill({ x: side * 5, y: 1, z: -1, w: 1, h: 2, d: 3 }, BARS);
    ctx.fill({ x: side, y: 0, z: 5, w: 1, h: 3, d: 1 }, "chiseled_tuff_bricks");
  }
  ctx.fill({ x: 0, y: 2, z: 5, w: 1, h: 1, d: 1 }, "chiseled_tuff_bricks");
  porthole(ctx, [0, 2, -5], "back");
}

/** The foot of the coil fills the middle; the keeper lives around it. */
function keeper(ctx: BuildContext): void {
  ctx.fill({ x: -1, y: 0, z: -1, w: 3, h: ROOF, d: 3 }, "polished_deepslate");
  ctx.fill({ x: -1, y: 1, z: -1, w: 3, h: 1, d: 3 }, COPPER.full);
  ctx.fill({ x: -1, y: 3, z: -1, w: 3, h: 1, d: 3 }, COPPER.full);
  for (const z of [-1, 1]) ctx.set(0, 2, z, BULB);
  for (const x of [-1, 1]) ctx.set(x, 2, 0, BULB);
  ctx.set(3, 0, -2, ctx.mat.block("barrel", { facing: "up" }));
  ctx.set(2, 0, -3, "water_cauldron[level=2]");
  ctx.set(-3, 0, -2, "red_bed[facing=north,part=head]");
  ctx.set(-3, 0, -1, "red_bed[facing=north,part=foot]");
  ctx.set(-3, 0, 2, "grindstone[face=floor,facing=east]");
  ctx.set(3, 0, 2, "polished_tuff_stairs[facing=east]");
  lantern(ctx, [0, ROOF - 1, -3], true);
}

function coil(ctx: BuildContext): void {
  for (let y = ROOF + 2; y < 17; y += 1) {
    const r = y < 9 ? 2.3 : 1.5;
    const wound = y % 2 === 0;
    disc(ctx, [0, y, 0], r, wound ? COPPER.full : "polished_tuff");
  }
  ctx.fill({ x: 0, y: 17, z: 0, w: 1, h: 4, d: 1 }, "polished_deepslate");
  toroid(ctx, [0, 18, 0], { radius: 4, thick: 1.4, kit: PATINA });
  for (const s of [-3, -2, -1, 1, 2, 3]) {
    ctx.set(s, 18, 0, COPPER.full);
    ctx.set(0, 18, s, COPPER.full);
  }
  ctx.set(0, 21, 0, BULB);
  rod(ctx, [0, 22, 0], 2);
  for (const [x, z] of [
    [-3, -3],
    [3, 3],
    [-3, 3],
    [3, -3],
  ] as const) {
    ctx.set(x, 19, z, PATINA.full);
    rod(ctx, [x, 20, z], 2);
  }
  // Grounding chains drop from the ring to the eaves.
  for (const [x, z] of [
    [-4, 0],
    [4, 0],
    [0, -4],
    [0, 4],
  ] as const) {
    let y = 16;
    while (y > 0 && /air$|keep$/u.test(ctx.get(x, y, z))) {
      ctx.set(x, y, z, ctx.mat.axis(CHAIN, "y"));
      y -= 1;
    }
  }
}

export function stormCoil(ctx: BuildContext): void {
  den(ctx);
  coil(ctx);
  keeper(ctx);
}
