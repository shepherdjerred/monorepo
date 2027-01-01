/** Rooms for the Skylands structures: square, round, domed or cut from rock. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Box, Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  fitSolid,
  type Bounds,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";

type At = readonly [x: number, y: number, z: number];

/** A hollow square room: walls one block thick, and a floor just below it. */
export function room(
  ctx: BuildContext,
  box: Box,
  look: { wall: Material; floor: Material; post?: string; base?: Material },
): void {
  const { x, y, z, w, h, d } = box;
  ctx.fill({ x, y: y - 1, z, w, h: 1, d }, look.floor);
  ctx.fill(box, look.wall);
  if (look.base !== undefined) ctx.fill({ ...box, h: 1 }, look.base);
  ctx.fill({ x: x + 1, y, z: z + 1, w: w - 2, h, d: d - 2 }, ctx.AIR);
  if (look.post === undefined) return;
  const post = ctx.mat.axis(look.post, "y");
  for (const px of [x, x + w - 1])
    for (const pz of [z, z + d - 1])
      ctx.fill({ x: px, y, z: pz, w: 1, h, d: 1 }, post);
}

const ROUND = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/**
 * A hollow round tower of height `h` whose radius follows `radius(level)`.
 * The wall closes even where the tower narrows or swells. The floor lies just below.
 */
export function roundRoom(
  ctx: BuildContext,
  at: { x: number; y: number; z: number; h: number },
  radius: (level: number) => number,
  look: { wall: Material; floor: Material },
): void {
  const levels = Array.from({ length: at.h }, (_, v) => radius(v));
  const reach = Math.ceil(Math.max(...levels));
  for (const [dx, v, dz] of cellsIn([
    -reach,
    -1,
    -reach,
    reach,
    at.h - 1,
    reach,
  ])) {
    const r = radius(Math.max(0, v));
    if (Math.hypot(dx, dz) >= r) continue;
    const least = Math.min(r, radius(v + 1), radius(Math.max(0, v - 1)));
    const edge = ROUND.some(([a, b]) => Math.hypot(dx + a, dz + b) >= least);
    const inner = edge ? look.wall : ctx.AIR;
    ctx.set(at.x + dx, at.y + v, at.z + dz, v < 0 ? look.floor : inner);
  }
}

/** A hollow dome (or cone, with `power` 1) standing on `at`, its middle. */
export function dome(
  ctx: BuildContext,
  at: At,
  size: { r: number; rise: number; power?: number },
  kit: Kit,
): void {
  const [cx, cy, cz] = at;
  const { r, rise, power = 2 } = size;
  const reach = Math.ceil(r) + 1;
  const depth = (x: number, y: number, z: number, thick: number): boolean => {
    const out = Math.hypot(x - cx - 0.5, z - cz - 0.5) / (r - thick);
    const up = Math.max(0, y - cy) / (rise - thick);
    return out ** power + up ** power < 1;
  };
  const bounds: Bounds = [
    cx - reach,
    cy,
    cz - reach,
    cx + reach,
    cy + Math.ceil(rise),
    cz + reach,
  ];
  fitSolid(ctx, {
    bounds,
    inside: (x, y, z) => depth(x, y, z, 0) && !depth(x, y, z, 1.25),
    kit,
  });
  for (const [x, y, z] of cellsIn(bounds))
    if (depth(x + 0.5, y + 0.5, z + 0.5, 1.25) && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, ctx.AIR);
}

const AROUND = [...cellsIn([-1, -1, -1, 1, 1, 1])];

/**
 * Faces everything cut below ground with `rock`, corners too, so no cave, soil
 * or loose sand shows, and no water can find a way out. Call it after digging.
 */
export function lineRock(
  ctx: BuildContext,
  bounds: Bounds,
  rock: Material,
): void {
  const open = (x: number, y: number, z: number): boolean =>
    y < 0 && /air$|water|bubble/u.test(ctx.get(x, y, z));
  const faces = [...cellsIn(bounds)].filter(
    ([x, y, z]) =>
      y < 0 &&
      ctx.get(x, y, z) === ctx.KEEP &&
      AROUND.some(([a, b, c]) => open(x + a, y + b, z + c)),
  );
  for (const [x, y, z] of faces) ctx.set(x, y, z, rock);
}

/** Takes away whatever no longer hangs together with the ground at y = 0. */
export function prune(ctx: BuildContext, bounds: Bounds): void {
  const solid = ([x, y, z]: At): boolean => {
    const here = ctx.get(x, y, z);
    return here !== ctx.KEEP && here !== ctx.AIR;
  };
  const held = new Set<string>();
  const queue = [...cellsIn(bounds)].filter((at) => at[1] === 0 && solid(at));
  for (const at of queue) {
    const key = at.join(",");
    if (held.has(key)) continue;
    held.add(key);
    const [x, y, z] = at;
    for (const next of [
      [x + 1, y, z],
      [x - 1, y, z],
      [x, y + 1, z],
      [x, y - 1, z],
      [x, y, z + 1],
      [x, y, z - 1],
    ] as const)
      if (next[1] > 0 && solid(next)) queue.push(next);
  }
  for (const at of cellsIn(bounds))
    if (at[1] > 0 && solid(at) && !held.has(at.join(",")))
      ctx.set(...at, ctx.AIR);
}

/** Both halves of a door, seen from the side it opens towards. */
export function door(
  ctx: BuildContext,
  [x, y, z]: At,
  facing: Dir,
  id: string,
): void {
  for (const [i, half] of (["lower", "upper"] as const).entries())
    ctx.set(
      x,
      y + i,
      z,
      ctx.mat.block(id, {
        half,
        facing: { front: "south", back: "north", left: "west", right: "east" }[
          facing
        ],
      }),
    );
}

/**
 * Turning arms in the plane of constant z, one for every angle in degrees.
 * Each is a spar with cloth on its trailing side, `width(along)` blocks wide.
 */
export function arms(
  ctx: BuildContext,
  [cx, cy, z]: At,
  turn: { angles: readonly number[]; from: number; to: number },
  look: {
    spar: string;
    width: (along: number) => number;
    cloth: (along: number) => Material;
  },
): void {
  const r = Math.ceil(turn.to);
  for (const angle of turn.angles) {
    const [c, s] = [Math.cos, Math.sin].map((f) => f((angle * Math.PI) / 180));
    const [cos = 1, sin = 0] = [c, s];
    const axis = Math.abs(cos) >= Math.abs(sin) ? "x" : "y";
    for (const [dx, dy] of cellsIn([-r, -r, 0, r, r, 0])) {
      const along = dx * cos + dy * sin;
      const off = dx * sin - dy * cos;
      if (along > turn.to) continue;
      const at = [cx + dx, cy + dy, z] as const;
      if (along > 0 && off > -0.6 && off < 0.72)
        ctx.set(...at, ctx.mat.axis(look.spar, axis));
      else if (along > turn.from && off > 0 && off < look.width(along) + 0.6)
        ctx.set(...at, look.cloth(along));
    }
  }
}
