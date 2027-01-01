/** Ice that grew over things, and what travellers carry. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const WOOD = "spruce_planks";
export const DARK = "stripped_dark_oak_log";
export const POST = "stripped_spruce_log";
export const CLOTH = {
  full: "smooth_quartz",
  stairs: "smooth_quartz_stairs",
  slab: "smooth_quartz_slab",
} as const;

/** True where nothing has been built. */
const free = (ctx: BuildContext, x: number, y: number, z: number): boolean =>
  Math.max(Math.abs(x), Math.abs(z)) <= 10 && ctx.get(x, y, z) === ctx.KEEP;

/** A spike of ice leaning from its foot to its tip. */
export function spike(
  ctx: BuildContext,
  foot: Cell,
  tip: Cell,
  r: number,
): void {
  const tall = tip[1] - foot[1];
  const reach = Math.ceil(r);
  for (const [dx, dy, dz] of cellsIn([-reach, 0, -reach, reach, tall, reach])) {
    const t = dy / tall;
    const lean = [(tip[0] - foot[0]) * t, (tip[2] - foot[2]) * t] as const;
    const [x, y, z] = [
      foot[0] + dx + Math.round(lean[0]),
      foot[1] + dy,
      foot[2] + dz + Math.round(lean[1]),
    ];
    if (Math.hypot(dx, dz) > r * (1 - t) + 0.35 || !free(ctx, x, y, z))
      continue;
    const blue = ctx.noise(x * 3 + y * 2, z * 3, { scale: 3 }) > 0.52;
    ctx.set(x, y, z, blue ? "blue_ice" : "packed_ice");
  }
}

/** A drift: a low heap of snow against something. */
export function drift(
  ctx: BuildContext,
  [cx, cz]: readonly [number, number],
  [rx, rz]: readonly [number, number],
  tall: number,
): void {
  for (const [dx, , dz] of cellsIn([-rx, 0, -rz, rx, 0, rz])) {
    const d = Math.hypot(dx / (rx + 0.5), dz / (rz + 0.5));
    const rough = ctx.noise((cx + dx) * 3, (cz + dz) * 3, { scale: 3 }) * 0.5;
    const level = (1 - d) * tall + rough;
    const [x, z] = [cx + dx, cz + dz];
    if (d > 1 || !free(ctx, x, 0, z)) continue;
    const full = Math.floor(level);
    for (let y = 0; y < full; y += 1)
      if (free(ctx, x, y, z)) ctx.set(x, y, z, "snow_block");
    const layers = Math.max(1, Math.round((level - full) * 8));
    if (free(ctx, x, full, z))
      ctx.set(x, full, z, `snow[layers=${Math.min(7, layers).toString()}]`);
  }
}

/** A dead fire in a ring of stones, with logs to sit on. */
export function deadFire(ctx: BuildContext, [x, y, z]: Cell): void {
  ctx.set(x, y, z, "campfire[lit=false]");
  for (const [dx, dz] of [
    [-2, 0],
    [0, -2],
    [2, 1],
  ] as const)
    ctx.set(x + dx, y, z + dz, `${POST}[axis=${dx === 0 ? "x" : "z"}]`);
  ctx.set(x - 2, y, z + 1, `${POST}[axis=z]`);
}

/** A tent: two sloping sides over a bedroll, open to the front (+z). */
export function tent(ctx: BuildContext, [x, y, z]: Cell, long: number): void {
  for (let i = 0; i < long; i += 1) {
    for (const side of [-1, 1]) {
      const ascend = side < 0 ? "right" : "left";
      ctx.set(x + side * 2, y, z + i, ctx.mat.stairs(CLOTH.stairs, { ascend }));
      ctx.set(x + side, y + 1, z + i, ctx.mat.stairs(CLOTH.stairs, { ascend }));
      ctx.set(x + side, y, z + i, ctx.AIR);
    }
    ctx.set(x, y + 2, z + i, `${CLOTH.slab}[type=bottom]`);
    ctx.fill({ x, y, z: z + i, w: 1, h: 2, d: 1 }, ctx.AIR);
  }
  ctx.fill({ x, y, z, w: 1, h: 2, d: 1 }, CLOTH.full);
  ctx.fill({ x: x - 1, y, z, w: 3, h: 1, d: 1 }, CLOTH.full);
  ctx.set(x - 1, y, z + 1, "orange_bed[facing=north,part=head]");
  ctx.set(x - 1, y, z + 2, "orange_bed[facing=north,part=foot]");
  ctx.set(x + 1, y, z + 1, "barrel[facing=up]");
  ctx.set(x + 1, y - 1, z + 2, "packed_ice");
  lantern(ctx, [x + 1, y, z + 2], false);
}
