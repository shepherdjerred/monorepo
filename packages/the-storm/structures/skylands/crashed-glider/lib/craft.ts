/** The glider itself, in its own right, up and front: 12 long, 12 across. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type {
  Bounds,
  Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  cutCopper,
  fitPosed,
  planks,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

/** No part of any wreck leaves this box. */
export const YARD: Bounds = [-7, -1, -7, 7, 7, 7];

const SAIL = {
  full: "smooth_quartz",
  stairs: "smooth_quartz_stairs",
  slab: "smooth_quartz_slab",
} as const;
const STRIPE = cutCopper("waxed_weathered");
const BODY = planks("spruce");
const RIB = planks("dark_oak");

const sail = (u: number): Kit =>
  Math.abs(u) > 3.5 && Math.abs(u) < 4.6 ? STRIPE : SAIL;

/** One wing: `side` -1 left, 1 right; it starts at `root` from the keel. */
export function wing(
  ctx: BuildContext,
  pose: Pose,
  side: number,
  [root, tip]: readonly [number, number],
): void {
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => {
      const out = u * side;
      const back = out > 4.5 ? -0.5 : -1.5;
      // A torn tip is ragged: the trailing edge broke off first.
      const end = w < 0.5 ? tip - 1 : tip;
      return (
        out > root && out < end && Math.abs(v) < 0.4 && w < 1.5 && w > back
      );
    },
    kit: (u) => sail(u),
  });
}

/** The body, whole from `back` to `nose`, counted forward from the wings. */
export function hull(
  ctx: BuildContext,
  pose: Pose,
  [back, nose]: readonly [number, number],
): void {
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => {
      const thick = w > -1 ? 1.45 : 1.45 + (w + 1) * 0.17;
      return w > back && w < nose && Math.hypot(u, v) < thick;
    },
    kit: (_u, v, w) => (v < -0.8 || Math.abs(w + 2) < 0.5 ? RIB : BODY),
  });
}

/** The tail plane and the fin. */
export function tail(ctx: BuildContext, pose: Pose): void {
  fitPosed(ctx, pose, {
    bounds: YARD,
    inside: (u, v, w) => {
      const plane = Math.abs(v) < 0.55 && Math.abs(u) < 2.5;
      const fin = Math.abs(u) < 0.5 && v > 0 && v < 2.5;
      return w > -6.5 && w < -4.5 && (plane || fin);
    },
    kit: (u, v) => (v > 1.5 || Math.abs(u) > 1.5 ? STRIPE : SAIL),
  });
}

/** The body with its tail on. */
export function body(ctx: BuildContext, pose: Pose, nose: number): void {
  hull(ctx, pose, [-6, nose]);
  tail(ctx, pose);
}

/**
 * A whole wing in clean half steps from (`x`, `y`) outwards, half a block up
 * every `run` blocks (down when `run` is negative).
 */
export function slopedWing(
  ctx: BuildContext,
  root: { x: number; y: number; z: number },
  side: number,
  run: number,
): void {
  for (let out = 0; out < 6; out += 1) {
    const half = root.y * 2 + Math.trunc(out / run);
    const type = half % 2 === 0 ? "bottom" : "top";
    const kit = out === 3 ? STRIPE : SAIL;
    const slab = `${kit.slab}[type=${type}]`;
    const next = root.y * 2 + Math.trunc((out + 1) / run);
    const d = out > 4 ? 3 : 4;
    const at = { x: root.x + side * out, y: Math.floor(half / 2) };
    ctx.fill({ ...at, z: root.z + 3 - d, w: 1, h: 1, d }, slab);
    // Where the wing passes into the next block, a rib holds the two together.
    const step = Math.floor(next / 2) - at.y;
    const rib = `${kit.slab}[type=${step > 0 ? "bottom" : "top"}]`;
    if (step !== 0 && out < 5)
      ctx.fill(
        { x: at.x, y: at.y + step, z: root.z + 3 - d, w: 1, h: 1, d },
        rib,
      );
  }
}
