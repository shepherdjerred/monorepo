/** The monks' cells: a row of small rooms cut under the court, on the second terrace. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { door } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import { lantern } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BLUE,
  floor,
  lancet,
  plaster,
  SLATE,
  STEP,
  stow,
  walls,
  type Plan,
  type Spot,
} from "./look.ts";

/** Furnishes a room from its left back corner; five wide and five deep. */
type Furnish = (ctx: BuildContext, at: Spot) => void;

const sleeper: Furnish = (ctx, [x, y, z]) => {
  ctx.set(x, y, z, "blue_bed[part=head,facing=north]");
  ctx.set(x, y, z + 1, "blue_bed[part=foot,facing=north]");
  ctx.set(x + 4, y, z, "bookshelf");
  ctx.set(x + 4, y + 1, z, "potted_blue_orchid");
  ctx.set(x + 4, y, z + 2, "lectern[facing=west,has_book=false]");
  ctx.set(x + 2, y, z, "candle[candles=2,lit=true]");
};

const refectory: Furnish = (ctx, [x, y, z]) => {
  for (const dx of [0, 1, 2, 3, 4])
    ctx.set(
      x + dx,
      y,
      z,
      dx === 2 ? "smoker[facing=south,lit=false]" : "polished_andesite",
    );
  for (const dx of [0, 4]) ctx.set(x + dx, y + 1, z, "potted_fern");
  ctx.set(x + 1, y + 1, z, "candle[candles=1,lit=true]");
  for (const dx of [1, 2, 3]) {
    ctx.set(x + dx, y, z + 2, "spruce_slab[type=top]");
    ctx.set(x + dx, y, z + 3, "spruce_stairs[facing=south]");
  }
  ctx.set(x + 4, y, z + 4, "barrel[facing=up]");
};

const weaver: Furnish = (ctx, [x, y, z]) => {
  ctx.set(x + 4, y, z, "loom[facing=south]");
  ctx.set(x + 3, y, z, "loom[facing=south]");
  for (const [dy, wool] of ["blue_wool", "white_wool"].entries())
    ctx.set(x, y + dy, z, wool);
  ctx.set(x + 1, y, z, "light_gray_wool");
  ctx.set(x, y, z + 1, "barrel[facing=east]");
  ctx.fill({ x: x + 1, y, z: z + 2, w: 3, h: 1, d: 2 }, "blue_carpet");
};

/** One who left: the bed stripped, a bag packed, and the plants grown. */
const leaver: Furnish = (ctx, [x, y, z]) => {
  ctx.set(x + 4, y, z, "white_bed[part=head,facing=north]");
  ctx.set(x + 4, y, z + 1, "white_bed[part=foot,facing=north]");
  ctx.set(x, y, z, "flowering_azalea_leaves[persistent=true]");
  ctx.set(x, y + 1, z, "azalea_leaves[persistent=true]");
  ctx.set(x + 1, y, z, "azalea_leaves[persistent=true]");
  ctx.set(x, y, z + 3, "chest[facing=east,type=single]");
};

const ROOMS = { sleeper, refectory, weaver, leaver };
export type RoomKind = keyof typeof ROOMS;

const FLOORS: Record<RoomKind, string> = {
  sleeper: "spruce_planks",
  refectory: "polished_andesite",
  weaver: "stripped_spruce_wood[axis=x]",
  leaver: "dark_oak_planks",
};

/** The back wall, each room with its own: what you see from the door. */
const BACKS: Record<RoomKind, (dx: number, v: number) => string | null> = {
  sleeper: (_dx, v) => (v < 2 ? "spruce_planks" : null),
  refectory: (dx, v) => (dx !== 3 && v > 1 ? null : "bricks"),
  weaver: (dx, v) =>
    v < 1 || dx < 2 || dx > 4
      ? null
      : (dx + v) % 2 === 0
        ? "blue_wool"
        : "light_blue_wool",
  leaver: (dx, v) => ((dx * 2 + v * 3) % 5 < 2 ? "mossy_cobblestone" : null),
};

/** Rooms from left to right, their shared front wall at `z`. */
export function cells(
  ctx: BuildContext,
  at: { x: number; y: number; z: number },
  kinds: readonly RoomKind[],
): void {
  const { y, z } = at;
  for (const [i, kind] of kinds.entries()) {
    const x0 = at.x + i * 6;
    const plan: Plan = { x0, x1: x0 + 6, z0: z - 6, z1: z };
    walls(ctx, plan, [y, y + 4], false);
    floor(ctx, plan, y - 1, FLOORS[kind]);
    floor(ctx, plan, y + 4, "spruce_planks");
    for (const [dx, v] of cellsIn([1, 0, 0, 5, 3, 0])) {
      const block = BACKS[kind](dx, v);
      if (block !== null) ctx.set(x0 + dx, y + v, plan.z0, block);
    }
    ROOMS[kind](ctx, [x0 + 1, y, z - 5]);
    lantern(ctx, [x0 + 3, y + 3, z - 3], true);
    const shift = i % 2 === 0 ? 2 : 4;
    front(ctx, [x0 + shift, y, z], x0 + 6 - shift);
  }
}

/** A blue door under a small hood, and a window beside it. */
function front(ctx: BuildContext, [x, y, z]: Spot, windowX: number): void {
  door(ctx, [x, y, z], "front", "spruce_door");
  for (const dx of [-1, 1])
    for (const v of [0, 1, 2]) ctx.set(x + dx, y + v, z, BLUE);
  ctx.set(x, y + 2, z, BLUE);
  const [, dz] = STEP.front;
  for (const dx of [-1, 0, 1])
    stow(
      ctx,
      [x + dx, y + 3, z + dz],
      ctx.mat.stairs(String(SLATE.stairs), { ascend: "back" }),
    );
  lancet(ctx, [windowX, y + 1, z], 2, "front");
}

/** Keeps the ground off a strip of wall: white facing under the court. */
export function facing(
  ctx: BuildContext,
  box: readonly [x0: number, y0: number, x1: number, y1: number],
  z: number,
): void {
  const [x0, y0, x1, y1] = box;
  for (const [x, y] of cellsIn([x0, y0, 0, x1, y1, 0]))
    stow(ctx, [x, y, z], plaster(ctx));
}
