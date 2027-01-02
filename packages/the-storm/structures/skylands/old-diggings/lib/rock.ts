/** Cutting rooms out of rock, and what their walls are made of. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const BOX: Bounds = [-10, -24, -10, 10, -1, 10];
export const POST = "stripped_spruce_log";
export const CHAIN = "waxed_oxidized_copper_chain";

/** Every neighbour, corners too, so the facing has no seams. */
const AROUND = [...cellsIn([-1, -1, -1, 1, 1, 1])];
/** The neighbours through which a miner sees a wall. */
const SIDES = AROUND.filter(
  ([x, y, z]) => y >= 0 && Math.abs(x) + Math.abs(y) + Math.abs(z) === 1,
);

/** What the walls are made of where there is no ore. */
function plain(ctx: BuildContext, x: number, y: number, z: number): string {
  const grain = ctx.noise(x * 1.4 + y, z * 1.4 - y, { scale: 3 });
  if (y < -12) return grain > 0.55 ? "tuff" : "deepslate";
  return grain > 0.6 ? "andesite" : "stone";
}

function ore(ctx: BuildContext, x: number, y: number, z: number): string {
  const kind = ctx.noise(x + y + 200, z + y, { scale: 3 });
  const rock = y < -12 ? "deepslate_" : "";
  if (kind > 0.55) return `${rock}copper_ore`;
  return kind > 0.45 ? `${rock}iron_ore` : `${rock}coal_ore`;
}

/** How rich the rock is here. The peaks are lumps of a few blocks. */
const vein = (ctx: BuildContext, [x, y, z]: Cell): number =>
  ctx.noise(x + y * 1.7 + 60, z - y * 1.3 + 20, { scale: 2.2 });

/** Cuts a room out. What is already built in it goes too. */
export function dig(
  ctx: BuildContext,
  bounds: Bounds,
  inside: (x: number, y: number, z: number) => boolean = () => true,
): void {
  for (const [x, y, z] of cellsIn(bounds))
    if (inside(x, y, z)) ctx.set(x, y, z, ctx.AIR);
}

/**
 * Faces every cut with rock, and its richest `ores` blocks with ore. Call it
 * when all the digging is done: it also closes any cave or soil the digging
 * would have opened.
 */
export function faceRock(ctx: BuildContext, ores: number): void {
  const open = ([x, y, z]: Cell, [dx, dy, dz]: Cell): boolean =>
    y + dy < 0 && ctx.get(x + dx, y + dy, z + dz) === ctx.AIR;
  const faces = [...cellsIn(BOX)].filter(
    (at) =>
      ctx.get(...at) === ctx.KEEP && AROUND.some((step) => open(at, step)),
  );
  const seen = faces.filter(
    (at) => at[1] < -2 && SIDES.some((step) => open(at, step)),
  );
  const rich = seen
    .toSorted((a, b) => vein(ctx, b) - vein(ctx, a))
    .slice(0, ores);
  for (const at of faces) ctx.set(...at, plain(ctx, ...at));
  for (const at of rich) ctx.set(...at, ore(ctx, ...at));
}

/** A timber set across a gallery three wide and three high, with a lamp. */
export function timberSet(
  ctx: BuildContext,
  [x, floor, z]: readonly [number, number, number],
  across: "x" | "z",
): void {
  const [dx, dz] = across === "x" ? [1, 0] : [0, 1];
  for (const side of [-1, 1])
    ctx.fill(
      { x: x + dx * side, y: floor, z: z + dz * side, w: 1, h: 2, d: 1 },
      "spruce_fence",
    );
  beam(
    ctx,
    [x - dx, floor + 2, z - dz],
    [x + dx, floor + 2, z + dz],
    "stripped_dark_oak_log",
  );
}

/** A lamp under solid rock. */
export function roofLamp(
  ctx: BuildContext,
  x: number,
  y: number,
  z: number,
): void {
  ctx.set(x, y + 1, z, "waxed_cut_copper");
  lantern(ctx, [x, y, z], true);
}
