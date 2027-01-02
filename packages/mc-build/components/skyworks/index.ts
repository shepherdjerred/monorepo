/**
 * Fittings every Skylands structure shares: the round copper window, copper
 * lanterns, beams and chains that never break, footings for uneven ground,
 * and invisible light for roofs.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  fitSolid,
  type Bounds,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";

export type Cell = readonly [x: number, y: number, z: number];

/** For a list this long: the first draw that deals seeds 1, 2, 3… in order. */
const DEAL = new Map([
  [2, 2],
  [3, 27],
  [4, 82],
  [5, 863],
]);

/**
 * Picks one variant for this seed: seed 1 gives the first, seed 2 the second,
 * and so on to the end of the list. Later seeds are mixed. Takes 2 to 5
 * options. Call it once, before any other random number.
 */
export function variant<T>(ctx: BuildContext, options: readonly T[]): T {
  const draws = DEAL.get(options.length);
  if (draws === undefined) throw new Error("variant takes 2 to 5 options");
  let draw = 0;
  for (let i = 0; i < draws; i += 1) draw = ctx.rng();
  const picked = options[Math.floor(draw * options.length)];
  if (picked === undefined) throw new Error("the draw was outside [0, 1)");
  return picked;
}

/** A kit whose every part is a plain block name. */
export type PlainKit = { full: string; stairs: string; slab: string };

/** Full block, stairs and slab of one material, as `solids` takes them. */
export const planks = (wood: string): PlainKit => ({
  full: `${wood}_planks`,
  stairs: `${wood}_stairs`,
  slab: `${wood}_slab`,
});
export const cutCopper = (stage: string): PlainKit => ({
  full: `${stage}_cut_copper`,
  stairs: `${stage}_cut_copper_stairs`,
  slab: `${stage}_cut_copper_slab`,
});

/** The Skywrights' lantern: `hanging` needs a whole underside above it. */
export function lantern(
  ctx: BuildContext,
  [x, y, z]: Cell,
  hanging: boolean,
): void {
  const state = { hanging: hanging.toString() };
  ctx.set(x, y, z, ctx.mat.block("waxed_copper_lantern", state));
}

/** Where a porthole faces: an open ring along an axis, or a wall's outside. */
export type Facing = "x" | "z" | "front" | "back" | "left" | "right";
const INWARD = {
  front: "back",
  back: "front",
  left: "right",
  right: "left",
} as const;

/**
 * The mark of every Skylands building: a copper porthole three blocks across.
 * Standing free along an axis its corners are rounded; set in a wall, named by
 * the side it faces, they are only cut back, so no gap shows through.
 */
export function porthole(
  ctx: BuildContext,
  [x, y, z]: Cell,
  facing: Facing,
  glass = "glass_pane",
): void {
  const copper = cutCopper("waxed");
  const wall = facing === "x" || facing === "z" ? undefined : INWARD[facing];
  const acrossX = facing === "z" || facing === "front" || facing === "back";
  const towards = acrossX
    ? (["right", "left"] as const)
    : (["front", "back"] as const);
  ctx.set(x, y, z, glass);
  for (const b of [-1, 1]) ctx.set(x, y + b, z, copper.full);
  for (const [i, along] of towards.entries()) {
    const a = i * 2 - 1;
    const [px, pz] = acrossX ? [x + a, z] : [x, z + a];
    ctx.set(px, y, pz, copper.full);
    for (const [b, half] of [
      [-1, "top"],
      [1, "bottom"],
    ] as const) {
      const ascend = wall ?? along;
      const corner = ctx.mat.stairs("waxed_cut_copper_stairs", {
        ascend,
        half,
      });
      ctx.set(px, y + b, pz, corner);
    }
  }
}

/** The cells of a line, each sharing a face with the next. */
export function lineCells(from: Cell, to: Cell): Cell[] {
  const delta = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
  const steps = Math.abs(delta[0]) + Math.abs(delta[1]) + Math.abs(delta[2]);
  const at: [number, number, number] = [from[0], from[1], from[2]];
  const cells: Cell[] = [from];
  for (let i = 1; i <= steps; i += 1) {
    // Step along whichever axis has fallen furthest behind.
    const lag = ([0, 1, 2] as const).map((k) =>
      Math.abs(from[k] + (delta[k] * i) / steps - at[k]),
    );
    const k = ([0, 1, 2] as const).reduce((best, next) =>
      (lag[next] ?? 0) > (lag[best] ?? 0) + 1e-9 ? next : best,
    );
    at[k] += Math.sign(delta[k]);
    cells.push([at[0], at[1], at[2]]);
  }
  return cells;
}

/** A log, chain or rod from one cell to another, each block turned its way. */
export function beam(
  ctx: BuildContext,
  from: Cell,
  to: Cell,
  block: string,
): void {
  const [dx, dy, dz] = [0, 1, 2].map((k) =>
    Math.abs((to[k] ?? 0) - (from[k] ?? 0)),
  );
  const [ax = 0, ay = 0, az = 0] = [dx, dy, dz];
  const flat = ax >= az ? "x" : "z";
  const axis = ay >= Math.max(ax, az) ? "y" : flat;
  for (const [x, y, z] of lineCells(from, to))
    ctx.set(x, y, z, ctx.mat.axis(block, axis));
}

/** Where a tilted thing lies: its middle, and turns in degrees. */
export type Pose = {
  /** The cell its own 0,0,0 falls in. */
  at: Cell;
  /** About y: positive swings its front (+z) towards +x. */
  yaw?: number;
  /** About x: positive dips its front. */
  pitch?: number;
  /** About z: positive lifts its right (+x) side. */
  roll?: number;
};

const spin = (a: number, b: number, degrees: number): [number, number] => {
  const turn = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return [a * c - b * s, a * s + b * c];
};

/** World point (a cell's middle is +0.5) to the thing's own right, up, front. */
export function toLocal(pose: Pose, x: number, y: number, z: number): Cell {
  const [cx, cy, cz] = pose.at;
  const [u1, w1] = spin(x - cx - 0.5, z - cz - 0.5, pose.yaw ?? 0);
  const [v1, w] = spin(y - cy - 0.5, w1, -(pose.pitch ?? 0));
  const [u, v] = spin(u1, v1, -(pose.roll ?? 0));
  return [u, v, w];
}

/**
 * `fitSolid` for something that lies at an angle: a wreck, a fallen statue.
 * `inside` and `kit` see its own right, up and front, measured from its middle.
 * Parts thinner than 0.75 blocks may come out with holes.
 */
export function fitPosed(
  ctx: BuildContext,
  pose: Pose,
  solid: {
    bounds: Bounds;
    inside: (u: number, v: number, w: number) => boolean;
    kit: Kit | ((u: number, v: number, w: number) => Kit);
  },
): void {
  const { bounds, inside, kit } = solid;
  fitSolid(ctx, {
    bounds,
    inside: (x, y, z) => inside(...toLocal(pose, x, y, z)),
    kit:
      typeof kit === "function"
        ? (x, y, z) => kit(...toLocal(pose, x + 0.5, y + 0.5, z + 0.5))
        : kit,
  });
}

/** A floor of `deck` with `rail` round its edge, but for the `open` cells. */
export function platform(
  ctx: BuildContext,
  at: { x: number; y: number; z: number; w: number; d: number },
  look: {
    deck: Material;
    rail: Material;
    open: (x: number, z: number) => boolean;
  },
): void {
  const { x, y, z, w, d } = at;
  ctx.fill({ x, y, z, w, h: 1, d }, look.deck);
  const [x1, z1] = [x + w - 1, z + d - 1];
  for (const [cx, , cz] of cellsIn([x, y, z, x1, y, z1])) {
    const edge = cx === x || cx === x1 || cz === z || cz === z1;
    if (edge && !look.open(cx, cz)) ctx.set(cx, y + 1, cz, look.rail);
  }
}

/**
 * A ladder from `top` down to `bottom`, on a timber mast just behind it. The
 * ladder faces front (+z), so the climber gets off towards the front.
 */
export function mastLadder(
  ctx: BuildContext,
  at: { x: number; z: number; top: number; bottom: number },
  mast: string,
): void {
  const h = at.top - at.bottom + 1;
  const shaft = { y: at.bottom, w: 1, h, d: 1 };
  ctx.fill({ ...shaft, x: at.x, z: at.z - 1 }, ctx.mat.axis(mast, "y"));
  ctx.fill({ ...shaft, x: at.x, z: at.z }, "ladder[facing=south]");
}

/**
 * A steep gable roof one block thick over the walls `box`, its eaves one block
 * out on every side. The ridge runs along `ridge`; `infill` closes the ends.
 */
export function gable(
  ctx: BuildContext,
  box: { x: number; z: number; w: number; d: number; y: number },
  look: { ridge: "x" | "z"; kit: Kit; infill: Material },
): void {
  const { x, z, w, d, y } = box;
  const long = look.ridge === "z";
  const half = (long ? w : d) / 2;
  const middle = (long ? x : z) + half;
  const rise = Math.ceil(half);
  const reach = (px: number, py: number, pz: number): number =>
    Math.abs((long ? px : pz) - middle) + (py - y);
  const top = y + rise + 1;
  fitSolid(ctx, {
    bounds: [x - 1, y - 1, z - 1, x + w, top, z + d],
    inside: (px, py, pz) => {
      const r = reach(px, py, pz);
      return r > half && r < half + 1.3 && py > y - 0.5;
    },
    kit: look.kit,
  });
  for (const [cx, cy, cz] of cellsIn([x, y, z, x + w - 1, top, z + d - 1])) {
    if (reach(cx + 0.5, cy + 0.5, cz + 0.5) > half) continue;
    const along = long ? cz - z : cx - x;
    const end = along === 0 || along === (long ? d : w) - 1;
    // A stair or slab of the roof stays, but the end walls fill up behind it.
    if (end) ctx.set(cx, cy, cz, look.infill);
    else if (ctx.get(cx, cy, cz) === ctx.KEEP) ctx.set(cx, cy, cz, ctx.AIR);
  }
}

const PLANT =
  /air$|keep$|grass|fern|carpet|flower|dandelion|poppy|lantern|light\[|banner|candle/u;

/** Sinks everything standing on the ground into it, `depth` blocks down. */
export function footings(
  ctx: BuildContext,
  bounds: Bounds,
  material: Material,
  depth = 3,
): void {
  const [x0, , z0, x1, , z1] = bounds;
  for (const [x, , z] of cellsIn([x0, 0, z0, x1, 0, z1])) {
    if (PLANT.test(ctx.get(x, 0, z))) continue;
    for (let y = -1; y >= -depth; y -= 1)
      if (ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, material);
  }
}

/** Level of the hidden lights: no glow to see, and nothing spawns. */
const DIM = 8;
const GLOWS: readonly (readonly [match: RegExp, level: number])[] = [
  [/lantern\[|froglight|campfire\[.*lit=true|bulb\[.*lit=true/u, 15],
  [/candle\[.*lit=true/u, 3],
  [/light\[/u, DIM],
];
const SEE_THROUGH =
  /air$|glass|chain|lantern|fence|ladder|stairs|slab|door|carpet|candle|bars|_wall|rod|potted|bed\[|light\[|banner|grate|lever|sign/u;
const FLAT_TOP = /slab\[type=top|stairs\[.*half=top|grate/u;

/**
 * Hides a dim `light` wherever a mob could stand in the dark on a block this
 * build placed. Call it last. Cells never written count as rock where
 * `isRock` says so, and as air elsewhere.
 */
export function hideLights(
  ctx: BuildContext,
  bounds: Bounds,
  isRock: (x: number, y: number, z: number) => boolean = (_x, y) => y < 0,
): void {
  const clear = (x: number, y: number, z: number): boolean => {
    const state = ctx.get(x, y, z);
    return state === ctx.KEEP ? !isRock(x, y, z) : SEE_THROUGH.test(state);
  };
  const levels = new Map<string, number>();
  const shine = (source: Cell, level: number): void => {
    const queue: (readonly [Cell, number])[] = [[source, level]];
    for (const [[x, y, z], light] of queue) {
      const key = [x, y, z].join(",");
      if (light <= (levels.get(key) ?? 0)) continue;
      levels.set(key, light);
      for (const [dx, dy, dz] of FACES)
        if (clear(x + dx, y + dy, z + dz))
          queue.push([[x + dx, y + dy, z + dz], light - 1]);
    }
  };
  const cells = [...cellsIn(bounds)];
  for (const [x, y, z] of cells) {
    const level = GLOWS.find(([match]) => match.test(ctx.get(x, y, z)))?.[1];
    if (level !== undefined) shine([x, y, z], level);
  }
  const roomy = (x: number, y: number, z: number): boolean =>
    clear(x, y, z) && /air$|keep$|light\[/u.test(ctx.get(x, y, z));
  for (const [x, y, z] of cells) {
    const floor = ctx.get(x, y - 1, z);
    const stands =
      floor !== ctx.KEEP && (!SEE_THROUGH.test(floor) || FLAT_TOP.test(floor));
    const dark = !levels.has([x, y, z].join(","));
    if (!stands || !dark || !roomy(x, y, z) || !roomy(x, y + 1, z)) continue;
    ctx.set(x, y, z, ctx.mat.block("light", { level: DIM.toString() }));
    shine([x, y, z], DIM);
  }
}

const FACES: readonly Cell[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** A cell where an event puts somebody. */
export type Stand = readonly [name: string, x: number, y: number, z: number];

/** Cells that leave room for a body, as do cells the build leaves alone. */
const ROOM = /^minecraft:(?:light\[|.*carpet|.*pressure_plate)/u;
/** Blocks that do not carry anybody, or that nobody can step off. */
const UNSAFE =
  /^minecraft:(?:water|light\[|.*(?:_wall|fence|pane|bars|chain|(?<!sea_)lantern|candle|button|campfire))/u;

/**
 * Names `spots`, feet first. Call it when the building is finished: a cell where
 * nobody can stand fails the build, so moving a wall cannot break an event.
 */
export function stand(ctx: BuildContext, spots: readonly Stand[]): void {
  const open = (x: number, y: number, z: number) => {
    const block = ctx.get(x, y, z);
    return block === ctx.AIR || block === ctx.KEEP || ROOM.test(block);
  };
  for (const [name, x, y, z] of spots) {
    const floor = ctx.get(x, y - 1, z);
    const firm = floor !== ctx.AIR && floor !== ctx.KEEP && !UNSAFE.test(floor);
    if (!firm || !open(x, y, z) || !open(x, y + 1, z))
      throw new Error(
        `Nobody can stand at ${name} ${[x, y, z].join(" ")}: ${[y - 1, y, y + 1].map((v) => ctx.get(x, v, z)).join(", ")}`,
      );
    ctx.spot(name, x, y, z);
  }
}
