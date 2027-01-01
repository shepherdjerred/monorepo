/** The gas envelope: cream gores, teal scales, copper ribs and tail fins. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";

export const ENV = { y: 16, from: -23, to: 26, rx: 8.2, ry: 7.6 };

/** Radius factor along the ship: full amidships, tapering to a point at both ends. */
export function girth(z: number): number {
  const widest = 4;
  const t =
    z >= widest
      ? (z - widest) / (ENV.to + 0.5 - widest)
      : (widest - z) / (widest - ENV.from + 0.5);
  if (t >= 1) return 0;
  return z >= widest ? (1 - t ** 2) ** 0.82 : (1 - t ** 2) ** 0.72;
}

/** Scaled distance from the envelope's axis: 1 on the surface. */
function reach(x: number, y: number, z: number, grow = 0): number {
  const g = girth(z);
  if (g <= 0) return Infinity;
  return Math.hypot(
    (x - 0.5) / (ENV.rx * g + grow),
    (y - ENV.y - 0.5) / (ENV.ry * g + grow),
  );
}

/** An eleven-wide bay amidships leaves room for the emblem. */
const RIBS = [-16, -10, -4, 8, 14, 20];
const BADGE = 2;

/** Compass star on a teal roundel, `u` along the ship and `v` up. */
function emblem(u: number, v: number): string | null {
  const a = Math.abs(u);
  const b = Math.abs(v);
  if (Math.hypot(u, v) > 4.5) return null;
  if (a + b <= 2 || a + b === Math.max(a, b))
    return Math.hypot(u, v) > 3.1
      ? "waxed_oxidized_copper"
      : "orange_terracotta";
  return Math.hypot(u, v) > 3.1 ? "waxed_oxidized_copper" : "white_wool";
}

/** Livery: a teal belly whose painted line sweeps up and over at both ends. */
function skin(x: number, y: number, z: number): string {
  const a =
    (Math.atan2((y - ENV.y) / ENV.ry, Math.abs(x) / ENV.rx) * 180) / Math.PI;
  if (z >= ENV.to - 1 || z <= ENV.from + 2) return "waxed_cut_copper";
  const star = Math.abs(x) > 3 ? emblem(z - BADGE, y - ENV.y - 1) : null;
  if (star !== null) return star;
  const t = Math.abs(z - BADGE) / 24;
  const line = -36 + 145 * t ** 3;
  if (a < line - 34) return "dark_prismarine";
  if (a < line) return "waxed_oxidized_copper";
  if (a < line + 11) return "orange_terracotta";
  return Math.abs(x) <= 2 && y > ENV.y ? "waxed_oxidized_copper" : "white_wool";
}

/** Whether a cell's centre lies inside the cloth. */
const within = (x: number, y: number, z: number): boolean =>
  reach(x + 0.5, y + 0.5, z + 0.5) < 1;

/** Whether all six neighbours of a cell are inside too. */
const buried = (x: number, y: number, z: number): boolean =>
  within(x + 1, y, z) &&
  within(x - 1, y, z) &&
  within(x, y + 1, z) &&
  within(x, y - 1, z) &&
  within(x, y, z + 1) &&
  within(x, y, z - 1);

export function envelope(ctx: BuildContext): void {
  const { y: mid, from, to } = ENV;
  for (const [x, y, z] of cellsIn([-10, mid - 9, from, 10, mid + 9, to])) {
    // The ends and the flanks' widest cells are solid: no dark pockets.
    const filled = z <= -8 || z >= 13 || Math.abs(x) >= 7;
    if (within(x, y, z) && (filled || !buried(x, y, z)))
      ctx.set(x, y, z, skin(x, y, z));
  }
  for (const z of RIBS) rib(ctx, z);
  // Spine along the crown.
  for (let z = -19; z <= 21; z += 1) {
    const top = Math.floor(mid + 0.5 + ENV.ry * girth(z + 0.5) + 0.5);
    ctx.set(0, top, z, ctx.mat.axis("dark_oak_log", "z"));
  }
  walkway(ctx);
  for (const z of [from - 1, to, to + 1])
    ctx.set(0, mid, z, "waxed_copper_block");
  ctx.set(
    0,
    mid,
    to + 2,
    ctx.mat.block("waxed_lightning_rod", { facing: "south" }),
  );
}

/** A hoop standing one proud of the cloth. */
function rib(ctx: BuildContext, plane: number): void {
  const box = [-11, ENV.y - 10, plane, 11, ENV.y + 10, plane] as const;
  for (const [x, y, z] of cellsIn(box)) {
    if (within(x, y, z) || reach(x + 0.5, y + 0.5, z + 0.5, 1) >= 1) continue;
    const axis = Math.abs(x) > Math.abs(y - ENV.y) ? "y" : "x";
    ctx.set(x, y, z, ctx.mat.axis("stripped_spruce_wood", axis));
  }
}

/** A lit walkway inside, along the keel. */
function walkway(ctx: BuildContext): void {
  const level = ENV.y - 6;
  for (const [x, y, z] of cellsIn([-7, level, -7, 7, level, 12]))
    if (within(x, y, z) && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, walkwayFloor(x, z));
}

function walkwayFloor(x: number, z: number): string {
  const ax = Math.abs(x);
  const lit =
    (ax === 0 && [-7, -4, 2, 7, 12].includes(z)) ||
    (ax === 4 && [-1, 9].includes(z));
  if (lit) return "ochre_froglight";
  return ax <= 1 ? "spruce_planks" : "stripped_spruce_wood[axis=z]";
}

/** How far a tail fin stands out from the axis. */
function finSpan(z: number): number {
  const t = (z + 26) / 13;
  return t < 0 || t > 1 ? 0 : 11.5 - 7.5 * t ** 1.3;
}

/** The swallow-tail cut out of a fin's trailing edge. */
function finNotch(z: number): number {
  return [5.5, 4, 3, 2][z + 26] ?? 0;
}

/** Fin material at radius `r`, or null where there is no fin. */
function finPanel(r: number, z: number): string | null {
  const span = finSpan(z + 0.5);
  const notch = finNotch(z);
  if (r + 0.5 > span || r < notch) return null;
  const rim =
    z === -26 || r < notch + 1 || r + 1.5 > span || r + 1.5 > finSpan(z + 1.5);
  if (rim) return "dark_oak_planks";
  if ((z + 30) % 4 === 0) return "waxed_cut_copper";
  return r > 7 ? "orange_terracotta" : "waxed_oxidized_cut_copper";
}

/** Four tail fins, ribbed like a fish's. */
export function fins(ctx: BuildContext): void {
  for (const [r, , z] of cellsIn([0, 0, -26, 12, 0, -13])) {
    const panel = finPanel(r, z);
    if (panel === null) continue;
    for (const [x, y] of [
      [0, ENV.y + r],
      [0, ENV.y - r],
      [r, ENV.y],
      [-r, ENV.y],
    ] as const)
      if (y >= ENV.y - 8 && !within(x, y, z)) ctx.set(x, y, z, panel);
  }
}
