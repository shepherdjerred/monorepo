/** What the crash did to the ground, and what it strewed there. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type {
  Cell,
  Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { toWorld } from "./rig.ts";
import { hull, YARD, type Paint } from "./ship.ts";

/** A pit with its thrown-up rim, or a furrow when it is long. */
export type Scar = {
  at: readonly [x: number, z: number];
  size: readonly [rx: number, rz: number];
  deep: number;
  /** Height of the rim, at 1.25 times the pit's size. */
  rim: number;
};

function height(s: Scar, x: number, z: number, rough: number): number {
  const [cx, cz] = s.at;
  const r = Math.hypot((x - cx) / s.size[0], (z - cz) / s.size[1]) + rough;
  if (r < 1) return -s.deep * Math.min(1, (1 - r) * 2.2);
  return s.rim * Math.max(0, 1 - Math.abs(r - 1.22) * 4.5);
}

/** Ploughs the ground: call it after the hull, before stairs and debris. */
export function plough(ctx: BuildContext, scars: readonly Scar[]): void {
  for (const [x, , z] of cellsIn([YARD[0], 0, YARD[2], YARD[3], 0, YARD[5]])) {
    // The site is round, and only levelled that far.
    if (Math.hypot(x, z) > 27.5) continue;
    const rough = ctx.noise(x, z, { scale: 4, salt: 11 }) * 0.24 - 0.12;
    const all = scars.map((s) => height(s, x, z, rough));
    const low = Math.round(Math.min(...all));
    const top = low < 0 ? low : Math.round(Math.max(...all));
    if (top === 0 && !all.some((h) => h !== 0)) continue;
    furrow(ctx, x, z, top);
  }
}

/** One column of churned earth whose first air is at `top`. */
function furrow(ctx: BuildContext, x: number, z: number, top: number): void {
  for (let y = -6; y < Math.max(0, top); y += 1) {
    if (ctx.get(x, y, z) !== ctx.KEEP) continue;
    const earth = (x * 3 + z * 5) % 4 === 0 ? "rooted_dirt" : "coarse_dirt";
    ctx.set(x, y, z, y < top ? earth : ctx.AIR);
  }
}

/** A piece torn out of the ship's side, lying where it fell. */
export type Scrap = {
  /** Where its middle lies now, and how it has turned. */
  to: Cell;
  turn: Omit<Pose, "at">;
  /** Where on the ship it came from, and how big it is. */
  from: readonly [u: number, v: number, w: number];
  r: number;
};

/** Pieces of hull: the same planking, so you can tell where each belongs. */
export function scraps(
  ctx: BuildContext,
  list: readonly Scrap[],
  paint?: Paint,
): void {
  for (const { to, turn, from, r } of list) {
    const [x, y, z] = toWorld({ ...turn, at: [0, 0, 0] }, from);
    const pose: Pose = { ...turn, at: [to[0] - x, to[1] - y, to[2] - z] };
    const ragged = (u: number, v: number, w: number): number =>
      r + 0.9 * Math.sin(v * 2.1 + w * 1.3 + u);
    hull(
      ctx,
      pose,
      (u, v, w) =>
        Math.hypot(u - from[0], v - from[1], w - from[2]) < ragged(u, v, w) &&
        toWorld(pose, [u, v, w])[1] >= 0,
      paint,
    );
  }
}

/** Small things on the grass, leading the eye to her. */
export function litter(
  ctx: BuildContext,
  things: readonly (readonly [x: number, z: number, block: string])[],
): void {
  for (const [x, z, block] of things) {
    let y = 2;
    while (y > -3 && ctx.get(x, y - 1, z) === ctx.AIR) y -= 1;
    while (y > 0 && ctx.get(x, y - 1, z) === ctx.KEEP) y -= 1;
    if (ctx.get(x, y, z) === ctx.KEEP || ctx.get(x, y, z) === ctx.AIR)
      ctx.set(x, y, z, block);
  }
}
