/**
 * A round hut like a great bell, hung from a yoke. Inside, a gardener keeps
 * everything that will grow without ground.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  cutCopper,
  lantern,
  planks,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { booms, CHAIN, landing } from "./derrick.ts";

const FLOOR = -14;
const MID = 3;

const radius = (y: number): number => {
  const up = y - FLOOR;
  if (up < 0) return 3.9 + up * 1.1;
  return up < 5 ? 3.9 : Math.sqrt(Math.max(0, 16.5 - (up - 5) ** 2 * 1.15));
};

function shell(ctx: BuildContext): void {
  const away = (x: number, z: number): number =>
    Math.hypot(x - 0.5, z - MID - 0.5);
  fitSolid(ctx, {
    bounds: [-4, FLOOR - 3, MID - 4, 4, FLOOR + 9, MID + 4],
    inside: (x, y, z) => away(x, z) < radius(y),
    kit: (_x, y) => {
      if (y < FLOOR) return planks("dark_oak");
      if (y === FLOOR + 5) return cutCopper("waxed_weathered");
      return y > FLOOR + 4 ? cutCopper("waxed_oxidized") : planks("spruce");
    },
  });
  for (const [x, y, z] of cellsIn([
    -3,
    FLOOR + 1,
    MID - 3,
    3,
    FLOOR + 7,
    MID + 3,
  ]))
    if (Math.hypot(x, z - MID) < Math.min(2.9, radius(y + 0.5) - 1.1))
      ctx.set(x, y, z, ctx.AIR);
  // Glass all round at eye height, between the staves.
  for (const [x, z] of [
    [-4, MID],
    [4, MID],
    [0, MID - 4],
  ] as const)
    for (const i of [-1, 1]) {
      const [px, pz] = z === MID ? [x, z + i] : [x + i, z];
      // Clear the thickness of the staves behind each pane.
      const [bx, bz] = [
        Math.sign(x) * 3 + (x === 0 ? i : 0),
        x === 0 ? MID - 3 : pz,
      ];
      ctx.fill({ x: bx, y: FLOOR + 2, z: bz, w: 1, h: 2, d: 1 }, ctx.AIR);
      ctx.fill({ x: px, y: FLOOR + 2, z: pz, w: 1, h: 2, d: 1 }, "glass");
    }
  porthole(ctx, [0, FLOOR + 3, MID + 4], "front");
  ctx.set(0, FLOOR + 3, MID + 3, ctx.AIR);
}

function yoke(ctx: BuildContext): void {
  const top = FLOOR + 5;
  for (const x of [-5, 5])
    for (let y = 4; y > top; y -= 1)
      ctx.set(x, y, MID, ctx.mat.axis(CHAIN, "y"));
  for (const x of [-5, 5]) ctx.set(x, top, MID, "waxed_cut_copper");
}

function garden(ctx: BuildContext): void {
  const y = FLOOR + 1;
  for (const [x, z] of [
    [-2, MID - 1],
    [-2, MID + 1],
    [2, MID - 1],
  ] as const) {
    ctx.set(x, y, z, "composter");
  }
  ctx.set(-2, y, MID, "moss_block");
  ctx.set(-2, y + 1, MID, "flowering_azalea");
  ctx.set(-1, y, MID + 2, "moss_block");
  ctx.set(-1, y + 1, MID + 2, "fern");
  ctx.set(2, y, MID, "moss_block");
  ctx.set(2, y + 1, MID, "azalea");
  ctx.set(1, y, MID + 2, "barrel[facing=up]");
  ctx.set(1, y + 1, MID + 2, "flowering_azalea_leaves[persistent=true]");
  ctx.set(2, y, MID + 1, "potted_bamboo");
  ctx.set(-1, y, MID - 2, "water_cauldron[level=3]");
  // Roots and a lamp hang from the dome.
  lantern(ctx, [-1, ceiling(ctx, -1, MID), MID], true);
  for (const [x, z] of [
    [-1, MID + 1],
    [1, MID - 1],
    [1, MID + 1],
  ] as const)
    ctx.set(x, ceiling(ctx, x, z), z, "hanging_roots");
}

/** The highest air under the dome, just below the first whole block. */
function ceiling(ctx: BuildContext, x: number, z: number): number {
  for (let y = FLOOR + 2; y < FLOOR + 9; y += 1)
    if (ctx.get(x, y + 1, z) !== ctx.AIR) {
      ctx.set(x, y + 1, z, "waxed_oxidized_cut_copper");
      return y;
    }
  throw new Error("the dome is open");
}

export function bellHut(ctx: BuildContext): void {
  booms(ctx, 5, 5);
  beam(ctx, [-5, 5, MID], [5, 5, MID], "stripped_dark_oak_log");
  shell(ctx);
  yoke(ctx);
  garden(ctx);
  landing(ctx, { x: 0, z: MID, bottom: FLOOR + 1 });
}
