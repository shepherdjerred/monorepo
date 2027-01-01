/** A round hut built where a great mangrove broke off: its roots still stand. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  dome,
  door,
  roundRoom,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { DARK, DECK, LEG, RAIL, REED, WEED } from "./fen.ts";

const Y = 5;

/** Nine roots arch out of one stump and go down into the mud. */
function roots(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-2, 0, -2, 2, 0, 2]))
    if (Math.hypot(x, z) < 2.3)
      ctx.fill({ x, y: 1, z, w: 1, h: Y - 1, d: 1 }, "mangrove_wood");
  for (const [x, z] of [
    [-5, -3],
    [-2, -6],
    [3, -5],
    [6, -1],
    [4, 4],
    [-1, 6],
    [-5, 3],
  ] as const) {
    const [kx, kz] = [Math.round(x * 0.7), Math.round(z * 0.7)];
    beam(ctx, [Math.sign(x), 4, Math.sign(z)], [kx, 3, kz], "mangrove_wood");
    beam(ctx, [kx, 3, kz], [x, 0, z], "mangrove_wood");
    beam(ctx, [x, 0, z], [x, -6, z], "mangrove_wood");
    ctx.set(kx, 2, kz, WEED);
  }
}

function hut(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-6, 0, -6, 6, 0, 6])) {
    const r = Math.hypot(x, z);
    if (r < 6.3) ctx.set(x, Y, z, DECK);
    if (r < 6.3 && Math.hypot(Math.abs(x) + 1, Math.abs(z) + 1) >= 6.3)
      ctx.set(x, Y + 1, z, RAIL);
  }
  roundRoom(ctx, { x: 0, y: Y + 1, z: -1, h: 4 }, () => 4.6, {
    wall: (_x, y) => (y === Y + 1 ? "packed_mud" : "mangrove_planks"),
    floor: "packed_mud",
  });
  for (const [x, z] of [
    [-3, -4],
    [3, -4],
    [-3, 2],
    [3, 2],
  ] as const)
    ctx.fill({ x, y: Y + 1, z, w: 1, h: 4, d: 1 }, LEG);
  dome(ctx, [0, Y + 5, -1], { r: 6, rise: 4.8, power: 1 }, REED);
  door(ctx, [0, Y + 1, 3], "front", "mangrove_door");
  for (const x of [-4, 4])
    ctx.fill({ x, y: Y + 2, z: -2, w: 1, h: 2, d: 3 }, "glass_pane");
  porthole(ctx, [0, Y + 3, -5], "back");
  mastLadder(ctx, { x: 3, z: 6, top: Y, bottom: -1 }, LEG);
  ctx.fill({ x: 3, y: Y + 1, z: 4, w: 1, h: 1, d: 2 }, ctx.AIR);
  ctx.fill({ x: 2, y: Y, z: 5, w: 3, h: 1, d: 1 }, DECK);
}

function inside(ctx: BuildContext): void {
  const y = Y + 1;
  // A hearth of mud in the middle; the herbalist's shelf round the back.
  ctx.set(0, y, -1, "campfire[lit=false]");
  ctx.set(-2, y, -4, "barrel[facing=up]");
  ctx.set(-2, y + 1, -4, "potted_red_mushroom");
  ctx.set(2, y, -4, "chest[facing=south,type=single]");
  ctx.set(3, y, -2, "brewing_stand");
  ctx.set(3, y, 0, "cauldron");
  ctx.set(-3, y, 1, "green_bed[facing=north,part=foot]");
  ctx.set(-3, y, 0, "green_bed[facing=north,part=head]");
  ctx.set(-3, y, -2, "potted_fern");
  ctx.fill({ x: -3, y: y + 4, z: -3, w: 7, h: 1, d: 1 }, `${DARK}[axis=x]`);
  lantern(ctx, [0, y + 3, -3], true);
  ctx.fill({ x: -3, y: y + 4, z: 1, w: 7, h: 1, d: 1 }, `${DARK}[axis=x]`);
  for (const x of [-2, 2]) ctx.set(x, y + 3, 1, "hanging_roots");
}

export function rootHut(ctx: BuildContext): void {
  roots(ctx);
  hut(ctx);
  inside(ctx);
  ctx.set(-4, Y + 1, 4, RAIL);
  lantern(ctx, [-4, Y + 2, 4], false);
  lantern(ctx, [0, Y - 1, 3], true);
}
