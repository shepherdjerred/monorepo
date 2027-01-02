/** Legs, reed roofs and fishing gear for the huts in the water. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  planks,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const LEG = "stripped_mangrove_log";
export const DARK = "stripped_dark_oak_log";
export const RAIL = "mangrove_fence";
export const DECK = "spruce_planks";
export const WEED = "mangrove_roots";
const THATCH = planks("bamboo_mosaic");
/** Bamboo mosaic stands in for reed: pale, and it has stairs and slabs. */
export const REED = {
  ...THATCH,
  full: "bamboo_mosaic",
} as const;

/** Legs from the mud up to `top`, with weed where the water comes. */
export function legs(
  ctx: BuildContext,
  at: readonly (readonly [x: number, z: number])[],
  top: number,
): void {
  for (const [x, z] of at) {
    beam(ctx, [x, -6, z], [x, top, z], LEG);
    ctx.fill({ x, y: -6, z, w: 1, h: 4, d: 1 }, "mangrove_wood");
  }
}

/** Crossed braces between two legs that stand in line. */
export function brace(ctx: BuildContext, a: Cell, b: Cell): void {
  beam(ctx, a, b, RAIL);
}

/** A steep four-sided reed roof, hollow, its eaves one block out. */
export function reedRoof(
  ctx: BuildContext,
  walls: { x: number; z: number; w: number; d: number; y: number },
  slope: number,
): void {
  const { x, z, w, d, y } = walls;
  const [mx, mz] = [x + w / 2, z + d / 2];
  const half = Math.min(w, d) / 2;
  const inset = (px: number, pz: number): number =>
    Math.min(w / 2 - Math.abs(px - mx), d / 2 - Math.abs(pz - mz));
  const top = y + Math.ceil((half + 1) * slope);
  fitSolid(ctx, {
    bounds: [x - 1, y - 1, z - 1, x + w, top, z + d],
    inside: (px, py, pz) => {
      const height = y - 1 + (inset(px, pz) + 1) * slope;
      return py < height && py > height - 1.35 && py > y - 1;
    },
    kit: REED,
  });
  for (const [cx, cy, cz] of cellsIn([x, y, z, x + w - 1, top, z + d - 1])) {
    const height = y - 1 + (inset(cx + 0.5, cz + 0.5) + 1) * slope;
    if (cy + 0.5 < height && ctx.get(cx, cy, cz) === ctx.KEEP)
      ctx.set(cx, cy, cz, ctx.AIR);
  }
}

/** A flat boat moored at water level, its bow to the front. */
export function punt(ctx: BuildContext, [x, y, z]: Cell, long: number): void {
  const wood = planks("dark_oak");
  ctx.fill(
    { x: x - 1, y, z, w: 3, h: 1, d: long },
    `${wood.slab}[type=bottom]`,
  );
  for (const side of [-1, 1])
    for (let i = 0; i < long; i += 1)
      ctx.set(
        x + side,
        y,
        z + i,
        ctx.mat.stairs(wood.stairs, { ascend: side < 0 ? "left" : "right" }),
      );
  ctx.set(x, y, z + long - 1, ctx.mat.stairs(wood.stairs, { ascend: "front" }));
  ctx.set(x, y, z, ctx.mat.stairs(wood.stairs, { ascend: "back" }));
}

/** Fish hung up to dry: a pole with lines under it. */
export function dryingRack(ctx: BuildContext, a: Cell, b: Cell): void {
  beam(ctx, a, b, DARK);
  const steps = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[2] - a[2]));
  for (let i = 1; i < steps; i += 2) {
    const x = a[0] + Math.sign(b[0] - a[0]) * i;
    const z = a[2] + Math.sign(b[2] - a[2]) * i;
    ctx.set(x, a[1] - 1, z, ctx.mat.axis("waxed_oxidized_copper_chain", "y"));
  }
}
