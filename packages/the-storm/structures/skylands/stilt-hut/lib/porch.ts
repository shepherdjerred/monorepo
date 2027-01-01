/** The fisher's house: one room under a tall reed roof, and a porch to sit on. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  door,
  room,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  lantern,
  mastLadder,
  platform,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  brace,
  DARK,
  DECK,
  dryingRack,
  LEG,
  legs,
  punt,
  RAIL,
  reedRoof,
} from "./fen.ts";

const Y = 4;

function frame(ctx: BuildContext): void {
  legs(
    ctx,
    [
      [-4, -5],
      [4, -5],
      [-4, 0],
      [4, 0],
      [-4, 4],
      [4, 4],
    ],
    Y - 1,
  );
  for (const x of [-4, 4]) brace(ctx, [x, 0, -4], [x, 3, -1]);
  for (const z of [-5, 4])
    ctx.fill({ x: -4, y: Y - 1, z, w: 9, h: 1, d: 1 }, `${DARK}[axis=x]`);
  platform(
    ctx,
    { x: -4, y: Y, z: 1, w: 9, d: 5 },
    { deck: DECK, rail: RAIL, open: (x, z) => x === 2 && z === 5 },
  );
  mastLadder(ctx, { x: 2, z: 6, top: Y, bottom: -1 }, LEG);
  ctx.fill({ x: 2, y: Y + 1, z: 5, w: 1, h: 2, d: 1 }, ctx.AIR);
}

function house(ctx: BuildContext): void {
  const at = { x: -4, z: -6, w: 9, d: 8 };
  room(
    ctx,
    { ...at, y: Y + 1, h: 4 },
    { wall: "mangrove_planks", floor: DECK, post: LEG },
  );
  ctx.fill({ x: -3, y: Y + 1, z: 1, w: 7, h: 1, d: 1 }, "packed_mud");
  ctx.fill({ x: -4, y: Y + 1, z: -5, w: 1, h: 1, d: 6 }, "packed_mud");
  ctx.fill({ x: 4, y: Y + 1, z: -5, w: 1, h: 1, d: 6 }, "packed_mud");
  ctx.fill({ x: -3, y: Y + 1, z: -6, w: 7, h: 1, d: 1 }, "packed_mud");
  reedRoof(ctx, { ...at, y: Y + 5 }, 1.1);
  door(ctx, [2, Y + 1, 1], "front", "mangrove_door");
  porthole(ctx, [-1, Y + 3, 1], "front");
  for (const x of [-4, 4])
    ctx.fill({ x, y: Y + 2, z: -3, w: 1, h: 2, d: 2 }, "glass_pane");
  ctx.fill({ x: -1, y: Y + 3, z: -6, w: 3, h: 1, d: 1 }, "glass_pane");
}

function inside(ctx: BuildContext): void {
  const y = Y + 1;
  ctx.set(-3, y, -5, "orange_bed[facing=west,part=head]");
  ctx.set(-2, y, -5, "orange_bed[facing=west,part=foot]");
  ctx.set(-3, y, -4, "barrel[facing=up]");
  ctx.set(-3, y + 1, -4, "potted_blue_orchid");
  ctx.set(3, y, -5, "smoker[facing=west,lit=false]");
  ctx.set(3, y, -4, "barrel[facing=up]");
  ctx.set(3, y, -1, "spruce_stairs[facing=east]");
  ctx.set(3, y, 0, "crafting_table");
  ctx.set(-3, y, 0, "chest[facing=east,type=single]");
  ctx.fill({ x: -1, y, z: -3, w: 3, h: 1, d: 2 }, "brown_carpet");
  ctx.fill({ x: -3, y: y + 4, z: -2, w: 7, h: 1, d: 1 }, `${DARK}[axis=x]`);
  lantern(ctx, [0, y + 3, -2], true);
}

export function porchHut(ctx: BuildContext): void {
  frame(ctx);
  house(ctx);
  inside(ctx);
  lantern(ctx, [4, Y + 2, 5], false);
  // A rack for fish along the left end of the porch.
  for (const z of [2, 5])
    ctx.fill({ x: -4, y: Y + 1, z, w: 1, h: 2, d: 1 }, RAIL);
  dryingRack(ctx, [-4, Y + 3, 2], [-4, Y + 3, 5]);
  ctx.set(-3, Y + 1, 4, "barrel[facing=up]");
  ctx.set(0, Y + 1, 2, "spruce_stairs[facing=north]");
  ctx.set(-1, Y + 1, 2, "spruce_stairs[facing=north]");
  punt(ctx, [5, 0, 2], 5);
}
