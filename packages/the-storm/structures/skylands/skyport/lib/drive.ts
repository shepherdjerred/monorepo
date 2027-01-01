/** The airship's engines: outriggers, nacelles and screws. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { empty, type Style } from "./style.ts";

/** Twin nacelles on outriggers, each with a four-bladed screw. */
export function drive(ctx: BuildContext, s: Style): void {
  for (const side of [-1, 1]) {
    outrigger(ctx, s, side);
    nacelle(ctx, s, side * 9);
    screw(ctx, s, side * 9);
  }
}

/** Height of the screws' shafts. */
const SHAFT = -2;

function outrigger(ctx: BuildContext, s: Style, side: number): void {
  const { mat } = ctx;
  const beam = mat.axis(s.frame, "x");
  for (let x = 3; x <= 9; x += 1)
    if (x >= 5 || empty(ctx, side * x, SHAFT, -9))
      ctx.set(side * x, SHAFT, -9, beam);
  const bracket = mat.stairs("spruce_stairs", {
    ascend: side > 0 ? "left" : "right",
    half: "top",
  });
  for (let x = 5; x <= 8; x += 1)
    ctx.set(side * x, SHAFT - 1, -9, x === 6 ? beam : bracket);
}

/** A copper pod with one bright band where the outrigger meets it. */
function nacelle(ctx: BuildContext, s: Style, cx: number): void {
  const band: Kit = {
    full: "waxed_cut_copper",
    stairs: "waxed_cut_copper_stairs",
    slab: "waxed_cut_copper_slab",
  };
  fitSolid(ctx, {
    bounds: [cx - 2, SHAFT - 2, -14, cx + 2, SHAFT + 2, -5],
    inside: (x, y, z) => {
      const t = (z + 9.5) / 4.6;
      const radius = 1.75 * Math.sqrt(Math.max(0, 1 - t * t));
      return Math.hypot(x - cx - 0.5, y - SHAFT - 0.5) < radius;
    },
    kit: (_x, _y, z) => (z === -9 ? band : s.copper.roof),
  });
}

function screw(ctx: BuildContext, s: Style, cx: number): void {
  const plane = -15;
  ctx.set(cx, SHAFT, plane + 1, "waxed_cut_copper");
  ctx.set(cx, SHAFT, plane + 2, "waxed_cut_copper");
  ctx.set(cx, SHAFT, plane, "waxed_copper_block");
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const blade = ctx.mat.axis(s.beam, dx === 0 ? "y" : "x");
    for (let r = 1; r <= 3; r += 1)
      ctx.set(
        cx + dx * r,
        SHAFT + dy * r,
        plane,
        r === 3 ? "waxed_cut_copper" : blade,
      );
  }
}
