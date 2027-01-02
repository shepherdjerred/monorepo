/**
 * Level rooms inside a hull that lies at an angle. People have lived in these
 * wrecks since, and laid true floors in them: a room is a slice of the ship at
 * one height of the world, and stairs in the world's own axes join them.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  toLocal,
  type Cell,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  DECK,
  depthIn,
  FORE,
  POOP,
  QUARTER,
  SKIN,
  YARD,
  type Part,
} from "./ship.ts";

/** Half of the ship, and how it lies. */
export type Piece = { pose: Pose; part: Part };

export type Room = {
  /** First air over the floor. */
  y: number;
  z: readonly [back: number, front: number];
  high: number;
  floor?: (x: number, z: number) => Material;
  /** True over the bilge, which is then packed with ballast. */
  bed?: true;
};

export const bare = (ctx: BuildContext, at: Cell): boolean => {
  const state = ctx.get(...at);
  return state === ctx.KEEP || state === ctx.AIR;
};

/** Sets a block only where there is room for it. */
export function stow(ctx: BuildContext, at: Cell, block: Material): void {
  if (bare(ctx, at)) ctx.set(...at, block);
}

/** The deck over your head at a station: what may be cut away ends below it. */
function roof(w: number): number {
  if (w > FORE + 0.9) return DECK.fore;
  if (w < POOP - 0.9) return DECK.poop;
  return w < QUARTER - 0.9 ? DECK.quarter : DECK.main;
}

/** True inside the planking and under the outer decks. */
export function indoors(
  piece: Piece,
  [x, y, z]: Cell,
  skin: number = SKIN - 0.15,
): boolean {
  const [u, v, w] = toLocal(piece.pose, x + 0.5, y + 0.5, z + 0.5);
  // The bottom planking is thicker than the sides, so keep clear of it.
  const deep = depthIn(u, v, w) > skin && depthIn(u, v - 0.7, w) > 0.85;
  return deep && v < roof(w) - 1.5 && piece.part(u, v, w);
}

const boards = (x: number, z: number): Material =>
  (x * 5 + Math.floor(z / 4) * 3) % 4 === 0 ? "spruce_planks" : "oak_planks";

/** Fills what is left under the lowest floors, down to the planking. */
function ballast(ctx: BuildContext, piece: Piece, [x, top, z]: Cell): void {
  for (let y = top; y >= YARD[1]; y -= 1) {
    const at = toLocal(piece.pose, x + 0.5, y + 0.5, z + 0.5);
    if (depthIn(...at) <= 0) return;
    stow(ctx, [x, y, z], "spruce_planks");
  }
}

/** Lays a level floor from side to side and clears the room over it. */
export function level(ctx: BuildContext, piece: Piece, room: Room): void {
  const { y, high, floor = boards } = room;
  const [back, front] = room.z;
  for (const [x, , z] of cellsIn([YARD[0], 0, back, YARD[3], 0, front])) {
    const wide = [y - 1, y].some((at) => indoors(piece, [x, at, z]));
    if (wide) ctx.set(x, y - 1, z, floor(x, z));
    if (wide && room.bed) ballast(ctx, piece, [x, y - 2, z]);
    for (let v = y; v < y + high; v += 1)
      if (indoors(piece, [x, v, z])) ctx.set(x, v, z, ctx.AIR);
  }
}

/** A wall across the ship with an opening two wide, or none. */
export function bulkhead(
  ctx: BuildContext,
  piece: Piece,
  at: { z: number; y: number; high: number; door?: number },
  wall: Material,
): void {
  for (let x = YARD[0]; x <= YARD[3]; x += 1)
    for (let y = at.y; y < at.y + at.high; y += 1) {
      const off = at.door === undefined ? 9 : x - at.door;
      const open = (off === 0 || off === 1) && y < at.y + 3;
      const jamb = (off === -1 || off === 2) && y < at.y + 4;
      const lintel = (off === 0 || off === 1) && y === at.y + 3;
      if (open || !indoors(piece, [x, y, at.z], 0.7)) continue;
      ctx.set(x, y, at.z, jamb || lintel ? "dark_oak_planks" : wall);
    }
}

const STEP = {
  front: [0, 1],
  back: [0, -1],
  left: [-1, 0],
  right: [1, 0],
} as const;

export type Stair = {
  /** The lowest tread, in the lane with the lowest x or z. */
  from: Cell;
  up: Dir;
  steps: number;
  wide?: number;
};

/** A straight stair with four blocks clear over every tread. */
export function stair(ctx: BuildContext, s: Stair, wood = "spruce"): void {
  const [dx, dz] = STEP[s.up];
  const tread = ctx.mat.stairs(`${wood}_stairs`, { ascend: s.up });
  for (let i = 0; i < s.steps; i += 1)
    for (let lane = 0; lane < (s.wide ?? 2); lane += 1) {
      const x = s.from[0] + dx * i + (dx === 0 ? lane : 0);
      const y = s.from[1] + i;
      const z = s.from[2] + dz * i + (dz === 0 ? lane : 0);
      ctx.set(x, y, z, tread);
      ctx.fill({ x, y: y + 1, z, w: 1, h: 4, d: 1 }, ctx.AIR);
      if (i > 0) stow(ctx, [x, y - 1, z], `${wood}_planks`);
    }
}

/** Every cell beside the hole a stair makes in the floor over it. */
function* aroundWell(s: Stair): Generator<[x: number, z: number]> {
  const [dx, dz] = STEP[s.up];
  const wide = s.wide ?? 2;
  const foot = Math.max(-1, s.steps - 6);
  for (let i = foot; i < s.steps; i += 1)
    for (let lane = -1; lane <= wide; lane += 1)
      if (i === foot || lane === wide || lane < 0)
        yield [
          s.from[0] + dx * i + (dx === 0 ? lane : 0),
          s.from[2] + dz * i + (dz === 0 ? lane : 0),
        ];
}

/** The cells beside the treads of a stair, from the third tread up. */
function* beside(s: Stair): Generator<Cell> {
  const [dx, dz] = STEP[s.up];
  for (let i = 2; i < s.steps; i += 1)
    for (const lane of [-1, s.wide ?? 2])
      yield [
        s.from[0] + dx * i + (dx === 0 ? lane : 0),
        s.from[1] + i,
        s.from[2] + dz * i + (dz === 0 ? lane : 0),
      ];
}

/**
 * A string and a rail on both sides of a stair. Two posts high: over one alone
 * you could step from the next tread up.
 */
function sideRail(ctx: BuildContext, s: Stair, post: string): void {
  const head = s.from[1] + s.steps;
  for (const [x, y, z] of beside(s)) {
    stow(ctx, [x, y, z], "spruce_planks");
    for (let v = y + 1; v < Math.min(y + 3, head); v += 1)
      stow(ctx, [x, v, z], post);
  }
}

/** Rails up a stair, and round the hole it makes in the floor over it. */
export function stairRail(ctx: BuildContext, s: Stair, post: string): void {
  sideRail(ctx, s, post);
  const y = s.from[1] + s.steps;
  for (const [x, z] of aroundWell(s))
    if (!bare(ctx, [x, y - 1, z])) stow(ctx, [x, y, z], post);
}
