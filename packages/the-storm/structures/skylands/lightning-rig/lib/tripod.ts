/**
 * Three leaning legs hold up a great copper hoop with one bulb in its eye. It
 * was never finished: a fourth footing stands empty but for the builder's kit.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lineCells,
  porthole,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { BARS, BULB, CHAIN, COPPER, disc, masonry, rod } from "./parts.ts";

const FEET: readonly Cell[] = [
  [-5, 0, 4],
  [5, 0, 4],
  [0, 0, -5],
];
const HUB = 11;
const EYE = 16;

function legs(ctx: BuildContext): void {
  const stone = masonry(ctx);
  for (const [x, y, z] of FEET) {
    ctx.fill({ x: x - 1, y: -1, z: z - 1, w: 3, h: 2, d: 3 }, stone);
    const top: Cell = [Math.sign(x), HUB, Math.sign(z)];
    for (const [cx, cy, cz] of lineCells([x, y + 1, z], top)) {
      ctx.set(cx, cy, cz, "polished_deepslate");
      ctx.set(cx - Math.sign(x), cy, cz, "polished_basalt[axis=y]");
    }
    ctx.set(x, 1, z, "chiseled_deepslate");
  }
  disc(ctx, [0, HUB, 0], 2.5, COPPER.full);
  disc(ctx, [0, HUB - 1, 0], 1.5, "polished_deepslate");
  disc(ctx, [0, HUB + 1, 0], 1.5, "polished_deepslate");
}

/** The hoop stands on the hub, facing front and back. */
function hoop(ctx: BuildContext): void {
  for (const [x, y] of cellsIn([-5, HUB, 0, 5, EYE + 5, 0])) {
    const r = Math.hypot(x, y - EYE);
    if (r > 3.5 && r < 4.6) ctx.set(x, y, 0, "waxed_oxidized_cut_copper");
    if (r > 4.4 && r < 4.6) ctx.set(x, y, 0, "waxed_cut_copper");
  }
  porthole(ctx, [0, EYE, 0], "z", BULB);
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const)
    for (const i of [2, 3])
      ctx.set(
        dx * i,
        EYE + dy * i,
        0,
        ctx.mat.axis(CHAIN, dx === 0 ? "y" : "x"),
      );
  rod(ctx, [0, EYE + 5, 0], 3);
  for (const s of [-3, 3]) rod(ctx, [s, EYE + 4, 0], 2);
}

/** The yard under it: a pad, a grounding plate and the empty footing. */
function yard(ctx: BuildContext): void {
  const { mat } = ctx;
  disc(ctx, [0, -1, 0], 3.4, "polished_tuff");
  disc(ctx, [0, -1, 0], 1.6, COPPER.full);
  beam(ctx, [0, HUB - 2, 0], [0, 2, 0], CHAIN);
  ctx.set(0, 1, 0, COPPER.full);
  ctx.set(0, 0, 0, BULB);
  for (const [dx, dz, ascend] of [
    [1, 0, "left"],
    [-1, 0, "right"],
    [0, 1, "back"],
    [0, -1, "front"],
  ] as const)
    ctx.set(dx, 0, dz, mat.stairs(COPPER.stairs, { ascend }));
  // Spare parts for the leg that never came.
  ctx.fill({ x: 4, y: -1, z: -5, w: 3, h: 1, d: 3 }, masonry(ctx));
  ctx.set(5, 0, -4, mat.block("barrel", { facing: "up" }));
  ctx.set(4, 0, -4, "polished_basalt[axis=x]");
  ctx.set(4, 0, -5, "polished_basalt[axis=x]");
  ctx.set(5, 0, -5, "polished_basalt[axis=x]");
  ctx.set(4, 1, -5, "polished_basalt[axis=x]");
  ctx.set(6, 0, -3, BARS);
  ctx.set(6, 0, -4, BARS);
  ctx.set(-4, 0, -4, "water_cauldron[level=3]");
}

export function tripod(ctx: BuildContext): void {
  yard(ctx);
  legs(ctx);
  hoop(ctx);
}
