/** Plaster, slate and blue: what every building of the monastery is made of. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";

/** A box by its corners, both of them part of it. */
export type Plan = { x0: number; z0: number; x1: number; z1: number };
export type Spot = readonly [x: number, y: number, z: number];

export const SLATE: Kit = {
  full: "deepslate_tiles",
  stairs: "deepslate_tile_stairs",
  slab: "deepslate_tile_slab",
};
/** Slate laid by hand: here and there a lighter or rougher course. */
export const roofing =
  (ctx: BuildContext) =>
  (x: number, y: number, z: number): Kit => {
    const shade = ctx.noise(x + y * 2, z - y * 2, { scale: 3, salt: 9 });
    if (shade > 0.6) return POLISHED;
    return shade < 0.36 ? ROUGH : SLATE;
  };
const POLISHED: Kit = {
  full: "polished_deepslate",
  stairs: "polished_deepslate_stairs",
  slab: "polished_deepslate_slab",
};
const ROUGH: Kit = {
  full: "deepslate_bricks",
  stairs: "deepslate_brick_stairs",
  slab: "deepslate_brick_slab",
};
export const PALE: Kit = {
  full: "polished_diorite",
  stairs: "polished_diorite_stairs",
  slab: "polished_diorite_slab",
};
export const BLUE = "blue_concrete";
export const BEAM = "stripped_spruce_log";

/** Whitewash over stone: bright, but not one flat colour. */
export function plaster(ctx: BuildContext): Material {
  return (x, y, z) => {
    const worn = ctx.noise(x * 1.3 + z, y * 1.1 - z, { scale: 5, salt: 4 });
    return worn > 0.52 ? "calcite" : "white_concrete";
  };
}

export const open = (ctx: BuildContext, [x, y, z]: Spot): boolean => {
  const state = ctx.get(x, y, z);
  return state === ctx.KEEP || state === ctx.AIR;
};

/** Sets a block only where there is room for it. */
export function stow(ctx: BuildContext, at: Spot, block: Material): void {
  if (open(ctx, at)) ctx.set(...at, block);
}

export function inPlan(plan: Plan, x: number, z: number, grow = 0): boolean {
  return (
    x >= plan.x0 - grow &&
    x <= plan.x1 + grow &&
    z >= plan.z0 - grow &&
    z <= plan.z1 + grow
  );
}

const onEdge = (p: Plan, x: number, z: number): boolean =>
  x === p.x0 || x === p.x1 || z === p.z0 || z === p.z1;

/** Four white walls with a dark foot and a blue line under the eaves. */
export function walls(
  ctx: BuildContext,
  plan: Plan,
  [y0, y1]: readonly [y0: number, y1: number],
  trim = true,
): void {
  const white = plaster(ctx);
  for (const [x, y, z] of cellsIn([
    plan.x0,
    y0,
    plan.z0,
    plan.x1,
    y1,
    plan.z1,
  ])) {
    if (!onEdge(plan, x, z)) ctx.set(x, y, z, ctx.AIR);
    else if (trim && y === y1) ctx.set(x, y, z, BLUE);
    else if (trim && y === y0) ctx.set(x, y, z, "polished_andesite");
    else ctx.set(x, y, z, white);
  }
}

export function floor(
  ctx: BuildContext,
  plan: Plan,
  y: number,
  block: Material,
): void {
  for (const [x, , z] of cellsIn([plan.x0, y, plan.z0, plan.x1, y, plan.z1]))
    ctx.set(x, y, z, block);
}

/** Part of the half width left at a share of the height: steep, with kicked eaves. */
const sweep = (t: number): number => 0.25 * (1 - t) ** 5 + 0.75 * (1 - t);

/** A steep slate roof over a plan, hollow inside, its white ends closed. */
export function steepRoof(
  ctx: BuildContext,
  plan: Plan,
  y: number,
  rise: number,
): void {
  const middle = (plan.x0 + plan.x1 + 1) / 2;
  const half = (plan.x1 - plan.x0 + 1) / 2 + 1.2;
  const shell = (x: number, py: number, inset: number): boolean => {
    const t = (py - y + inset) / rise;
    return (
      t < 1 &&
      Math.abs(x - middle) < half * sweep(Math.max(0, t)) - inset * 0.55
    );
  };
  fitSolid(ctx, {
    bounds: [plan.x0 - 2, y, plan.z0 - 1, plan.x1 + 2, y + rise, plan.z1 + 1],
    inside: (x, py) => shell(x, py, 0) && !shell(x, py, 1.5),
    kit: roofing(ctx),
  });
  const white = plaster(ctx);
  for (const [x, py, z] of cellsIn([
    plan.x0,
    y,
    plan.z0,
    plan.x1,
    y + rise,
    plan.z1,
  ])) {
    if (ctx.get(x, py, z) !== ctx.KEEP || !shell(x + 0.5, py + 0.5, 0))
      continue;
    ctx.set(x, py, z, z === plan.z0 || z === plan.z1 ? white : ctx.AIR);
  }
}

/** A square spire with a finial of copper. */
export function spire(
  ctx: BuildContext,
  plan: Plan,
  y: number,
  rise: number,
): void {
  const [mx, mz] = [(plan.x0 + plan.x1 + 1) / 2, (plan.z0 + plan.z1 + 1) / 2];
  const half = (plan.x1 - plan.x0 + 1) / 2 + 1.2;
  fitSolid(ctx, {
    bounds: [plan.x0 - 2, y, plan.z0 - 2, plan.x1 + 2, y + rise, plan.z1 + 2],
    inside: (x, py, z) => {
      const t = (py - y) / rise;
      return (
        Math.max(Math.abs(x - mx), Math.abs(z - mz)) < half * sweep(t) + 0.3
      );
    },
    kit: roofing(ctx),
  });
  const [cx, cz] = [Math.floor(mx), Math.floor(mz)];
  for (const [dy, block] of [
    [0, "waxed_cut_copper"],
    [1, "waxed_lightning_rod[facing=up]"],
  ] as const)
    ctx.set(cx, y + rise + dy, cz, block);
}

/** A tall narrow window: panes, a pale sill, and a hood of slate. */
export function lancet(
  ctx: BuildContext,
  [x, y, z]: Spot,
  high: number,
  out: Dir,
): void {
  const [dx, dz] = STEP[out];
  ctx.fill({ x, y, z, w: 1, h: high, d: 1 }, "blue_stained_glass_pane");
  const towards = BACK[out];
  const [ox, oz] = [x + dx, z + dz];
  for (const [at, half, kit] of [
    [y - 1, "top", PALE],
    [y + high, "bottom", SLATE],
  ] as const)
    if (ctx.get(ox, at, oz) === ctx.KEEP || ctx.get(ox, at, oz) === ctx.AIR)
      ctx.set(
        ox,
        at,
        oz,
        ctx.mat.stairs(String(kit.stairs), { ascend: towards, half }),
      );
}

export const STEP: Record<Dir, readonly [dx: number, dz: number]> = {
  front: [0, 1],
  back: [0, -1],
  left: [-1, 0],
  right: [1, 0],
};
export const BACK: Record<Dir, Dir> = {
  front: "back",
  back: "front",
  left: "right",
  right: "left",
};
