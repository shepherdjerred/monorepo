/** What all three markets share: their stone, niches, steps and drifts. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Cell } from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const TRIM = "cut_sandstone";
export const PALE = "smooth_sandstone";
export const DARK = "stripped_dark_oak_log";

/** The walls: sun-dried brick, darker than the sand around it. */
export const brick = (ctx: BuildContext): Material =>
  ctx.mat.noise(
    [
      ["mud_bricks", 7],
      ["packed_mud", 2],
    ],
    { scale: 3 },
  );
export const rock = (ctx: BuildContext): Material =>
  ctx.mat.noise(
    [
      ["sandstone", 3],
      ["smooth_sandstone", 2],
    ],
    { scale: 4 },
  );

const WAYS = {
  north: [0, -1],
  south: [0, 1],
  west: [-1, 0],
  east: [1, 0],
} as const;
export type Way = keyof typeof WAYS;
const LEFT = {
  north: "west",
  west: "south",
  south: "east",
  east: "north",
} as const;
export const BACK = {
  north: "south",
  south: "north",
  west: "east",
  east: "west",
} as const;

/** A place in a wall: `into` points away from whoever looks at it. */
export type Niche = { at: Cell; into: Way };

/** `u` to the right, `v` up and `w` into the wall. */
export function spot(
  { at, into }: Niche,
  u: number,
  v: number,
  w: number,
): Cell {
  const [a, b] = WAYS[into];
  return [at[0] + a * w - b * u, at[1] + v, at[2] + b * w + a * u];
}
export const leftOf = (into: Way): Way => LEFT[into];
export const rightOf = (into: Way): Way => BACK[LEFT[into]];

export function dig(ctx: BuildContext, [x0, y0, z0, x1, y1, z1]: Bounds): void {
  ctx.fill(
    { x: x0, y: y0, z: z0, w: x1 - x0 + 1, h: y1 - y0 + 1, d: z1 - z0 + 1 },
    ctx.AIR,
  );
}

/** An arched opening three wide and three high, `deep` blocks through. */
export function archway(ctx: BuildContext, niche: Niche, deep: number): void {
  for (const [u, v, w] of cellsIn([-2, 0, 0, 2, 3, deep - 1])) {
    const frame = Math.abs(u) === 2 || v === 3;
    const face = w === 0 ? TRIM : PALE;
    ctx.set(...spot(niche, u, v, w), frame ? face : ctx.AIR);
  }
  for (const w of [0, deep - 1])
    for (const u of [-1, 1]) {
      const facing = u < 0 ? leftOf(niche.into) : rightOf(niche.into);
      ctx.set(
        ...spot(niche, u, 2, w),
        ctx.mat.block("sandstone_stairs", { facing, half: "top" }),
      );
    }
}

/**
 * Steps down along `into`, `half` blocks either side of the middle. The first
 * tread is at `at`; the ground under every tread is filled to `base`.
 */
export function steps(
  ctx: BuildContext,
  flight: Niche,
  size: { count: number; half: readonly [number, number]; base: number },
): void {
  const [near, far] = size.half;
  for (let i = 0; i < size.count; i += 1)
    for (let u = near; u <= far; u += 1) {
      const [x, y, z] = spot(flight, u, -i, i);
      dig(ctx, [x, y, z, x, y + 3, z]);
      for (let under = size.base; under < y; under += 1)
        ctx.set(x, under, z, PALE);
      ctx.set(x, y, z, `smooth_sandstone_stairs[facing=${BACK[flight.into]}]`);
    }
}

/**
 * A heap of sand with its middle at `at`, in sandstone so that none of it can
 * fall. Each column starts on the first solid block below it.
 */
export function drift(
  ctx: BuildContext,
  [cx, cy, cz]: Cell,
  size: { r: number; h: number },
): void {
  const reach = Math.ceil(size.r);
  const empty = (x: number, y: number, z: number): boolean =>
    ctx.get(x, y, z) === ctx.AIR;
  for (const [x, , z] of cellsIn([
    cx - reach,
    0,
    cz - reach,
    cx + reach,
    0,
    cz + reach,
  ])) {
    const near = 1 - Math.hypot(x - cx, z - cz) / size.r;
    const high = near * size.h + ctx.noise(x, z, { scale: 3, salt: 7 }) * 0.8;
    if (high <= 0) continue;
    const top = cy + Math.floor(high) - 1;
    let y = cy;
    while (y > cy - 8 && empty(x, y - 1, z)) y -= 1;
    for (; y <= top && empty(x, y, z); y += 1) ctx.set(x, y, z, "sandstone");
    if (high % 1 > 0.45 && empty(x, y, z) && !empty(x, y - 1, z))
      ctx.set(x, y, z, "sandstone_slab[type=bottom]");
  }
}

/** Sand lying `high` blocks deep against what is already built. */
export function bank(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  high: number,
  skin: Material,
): void {
  const free = (y: number): boolean => ctx.get(x, y, z) === ctx.KEEP;
  const top = Math.floor(high);
  for (let y = 0; y < top; y += 1) if (free(y)) ctx.set(x, y, z, skin);
  if (high > 0 && high - top > 0.5 && free(top))
    ctx.set(x, top, z, "sandstone_slab[type=bottom]");
}

/** Posts of sandstone wall along a line, to lean on and to stop a fall. */
export function parapet(
  ctx: BuildContext,
  bounds: Bounds,
  open: (x: number, z: number) => boolean,
): void {
  for (const [x, y, z] of cellsIn(bounds))
    if (!open(x, z)) ctx.set(x, y, z, "sandstone_wall");
}
