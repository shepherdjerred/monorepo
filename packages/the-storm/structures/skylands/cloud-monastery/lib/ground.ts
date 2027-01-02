/** Terraces, the long stairs between them, and the white masonry that holds them. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { lantern } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BACK,
  inPlan,
  open,
  plaster,
  STEP,
  type Plan,
  type Spot,
} from "./look.ts";

/** One level of the monastery: its plans joined, at the height you walk on. */
export type Terrace = {
  y: number;
  plans: readonly Plan[];
  /** Cells with no parapet: where stairs and doors leave it. */
  gaps: readonly Plan[];
  paving: Material;
  parapet: "wall" | "fence";
};

// Corners count too: a player slips between two fences that only touch there.
const AROUND = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

const CAP = "deepslate_tile_slab[type=bottom]";

/** Every column of these plans, one plan after the other. */
function* ground(plans: readonly Plan[]): Generator<[x: number, z: number]> {
  for (const p of plans)
    for (const [x, , z] of cellsIn([p.x0, 0, p.z0, p.x1, 0, p.z1]))
      yield [x, z];
}

/** Lays a terrace two blocks thick and clears the air over it. */
export function lay(ctx: BuildContext, terrace: Terrace, high: number): void {
  const { y, plans, paving } = terrace;
  const white = plaster(ctx);
  for (const [x, z] of ground(plans)) {
    ctx.set(x, y - 1, z, paving);
    if (open(ctx, [x, y - 2, z])) ctx.set(x, y - 2, z, white);
    for (let v = 0; v < high; v += 1)
      if (ctx.get(x, y + v, z) === ctx.KEEP) ctx.set(x, y + v, z, ctx.AIR);
  }
}

/**
 * A parapet wherever a step would end in the air, but none inside `houses`.
 * Call it after building.
 */
export function parapet(
  ctx: BuildContext,
  terrace: Terrace,
  houses: readonly Plan[],
): void {
  const { y, plans, gaps } = terrace;
  const white = plaster(ctx);
  const on = (x: number, z: number): boolean =>
    plans.some((p) => inPlan(p, x, z));
  // A low wall beside the terrace can be stepped on, so it does not count.
  const solid = (x: number, z: number): boolean =>
    on(x, z) || !(open(ctx, [x, y, z]) || open(ctx, [x, y + 1, z]));
  for (const [x, z] of ground(plans)) {
    const rim = AROUND.some(([dx, dz]) => !solid(x + dx, z + dz));
    const gap = [...gaps, ...houses].some((p) => inPlan(p, x, z));
    if (!rim || gap || !open(ctx, [x, y, z])) continue;
    const timber = terrace.parapet === "fence";
    ctx.set(x, y, z, timber ? "spruce_fence" : white);
    if (!timber) ctx.set(x, y + 1, z, CAP);
  }
}

/** A straight stair, three lanes wide, going down from a floor. */
export type Flight = {
  /** The first step down, in the lane with the lowest x or z. */
  from: Spot;
  down: Dir;
  steps: number;
  wide: number;
  /** Solid sides: following the steps, level where it is cut into
   * ground, or only on the right where a house is on the left. */
  sides?: "stepped" | "level" | "right";
};

/** Every cell of a flight, with the height of its step. */
function* treads(
  f: Flight,
): Generator<[lane: number, x: number, y: number, z: number]> {
  const [dx, dz] = STEP[f.down];
  for (let i = 0; i < f.steps; i += 1)
    for (let lane = -1; lane <= f.wide; lane += 1)
      yield [
        lane,
        f.from[0] + dx * i + (dx === 0 ? lane : 0),
        f.from[1] - 1 - i,
        f.from[2] + dz * i + (dz === 0 ? lane : 0),
      ];
}

export function flight(ctx: BuildContext, f: Flight, stairs: string): void {
  const white = plaster(ctx);
  const step = ctx.mat.stairs(stairs, { ascend: BACK[f.down] });
  const level = f.sides === "level";
  for (const [lane, x, y, z] of treads(f)) {
    if (lane < 0 || lane === f.wide) {
      // The lamp's pillar is a block higher, or it would be a step up.
      const head = y === f.from[1] - 1;
      const against = f.sides === "right" && lane < 0;
      if (!against && f.sides !== undefined)
        flank(ctx, [x, y - 2, z], level && !head ? f.from[1] : y + 2, head);
      continue;
    }
    ctx.set(x, y - 1, z, white);
    ctx.set(x, y, z, step);
    const sky = level ? f.from[1] + 4 : y + 4;
    ctx.fill({ x, y: y + 1, z, w: 1, h: sky - y, d: 1 }, ctx.AIR);
  }
}

/** One column of the wall beside a stair, too high to step onto. */
export function flank(
  ctx: BuildContext,
  [x, y, z]: Spot,
  top: number,
  lamp = false,
): void {
  ctx.fill({ x, y, z, w: 1, h: top - y + 1, d: 1 }, plaster(ctx));
  // A light at the head of every stair shows where the way goes on.
  if (lamp) lantern(ctx, [x, top + 1, z], false);
  else ctx.set(x, top + 1, z, CAP);
}

/** The same light on a post, at the head of a stair indoors. */
export function newel(ctx: BuildContext, [x, y, z]: Spot): void {
  ctx.set(x, y, z, "dark_oak_log[axis=y]");
  lantern(ctx, [x, y + 1, z], false);
}

/** Masonry that leans out from the rock to carry something in front of it. */
export type Keel = {
  plan: Plan;
  /** Top course, and the lowest one. */
  y: readonly [top: number, bottom: number];
  /** How far its face draws back towards the rock, and its sides in, per course. */
  back: number;
  taper: number;
};

export function keel(ctx: BuildContext, spec: Keel): void {
  const { plan, back, taper } = spec;
  const [top, bottom] = spec.y;
  const white = plaster(ctx);
  const bounds: Bounds = [plan.x0, bottom, plan.z0, plan.x1, top, plan.z1];
  for (const [x, y, z] of cellsIn(bounds)) {
    const down = top - y;
    const front = plan.z1 - Math.round(down * back) - z;
    const side = Math.min(x - plan.x0, plan.x1 - x) - Math.round(down * taper);
    const rib = (x - plan.x0) % 4 === 0;
    if (front < (rib ? 0 : 1) || side < 0 || ctx.get(x, y, z) !== ctx.KEEP)
      continue;
    if (z < -5 && front > 2) continue;
    const course = down % 6 === 0 && front < 2;
    ctx.set(x, y, z, course ? "polished_andesite" : white);
  }
}

function spar(ctx: BuildContext, [x, y, z]: Spot): void {
  if (ctx.get(x, y, z) === ctx.KEEP)
    ctx.set(x, y, z, "stripped_spruce_wood[axis=z]");
}

/** A timber strut from the cliff up to the underside of a deck. */
export function struts(
  ctx: BuildContext,
  xs: readonly number[],
  from: readonly [y: number, z: number],
  to: readonly [y: number, z: number],
): void {
  const long = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
  for (const x of xs)
    for (let i = 0; i <= long * 2; i += 1) {
      const t = i / (long * 2);
      const y = Math.round(from[0] + (to[0] - from[0]) * t);
      const z = Math.round(from[1] + (to[1] - from[1]) * t);
      spar(ctx, [x, y, z]);
      spar(ctx, [x, y + 1, z]);
    }
}
