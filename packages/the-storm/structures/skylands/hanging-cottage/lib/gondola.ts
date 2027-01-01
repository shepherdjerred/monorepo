/**
 * An old cloud boat hung up on davits and lived in. Its owner said the cargo
 * was all sold. It is in the bilge, under the trapdoor.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  cutCopper,
  lantern,
  planks,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { booms, CHAIN, landing, POST } from "./derrick.ts";

const DECK = -12;
const KEEL = DECK - 3;
const MID = 4;

/** How far inside the hull a point is. The bow is at +x. */
function inHull(x: number, y: number, z: number): number {
  const along = (x - 0.5) / 6.9;
  const fine = along > 0 ? 1 - along ** 2 : 1 - Math.abs(along) ** 4;
  const depth = (y - KEEL) / 4;
  const beamAt =
    3.2 * Math.max(0, fine) ** 0.6 * Math.min(1, 0.55 + depth * 0.6);
  return beamAt - Math.abs(z - MID - 0.5);
}

function hull(ctx: BuildContext): void {
  fitSolid(ctx, {
    bounds: [-6, KEEL, 1, 7, DECK, 7],
    inside: (x, y, z) => inHull(x, y, z) > 0,
    kit: (_x, y) => {
      if (y === DECK) return planks("spruce");
      return y === DECK - 1 ? cutCopper("waxed_weathered") : planks("dark_oak");
    },
  });
  ctx.fill({ x: -2, y: DECK - 2, z: MID - 1, w: 5, h: 2, d: 3 }, ctx.AIR);
  // The rail stands on the last plank all the way round.
  const solid = (x: number, z: number): boolean => {
    const state = ctx.get(x, DECK, z);
    return state !== ctx.KEEP && state.includes("planks");
  };
  for (const [x, , z] of cellsIn([-6, DECK, 1, 7, DECK, 7])) {
    if (!solid(x, z)) continue;
    // Corners count, or the rail would have gaps where the bow narrows.
    const edge = [...cellsIn([-1, 0, -1, 1, 0, 1])].some(
      ([dx, , dz]) => !solid(x + dx, z + dz),
    );
    if (edge) ctx.set(x, DECK + 1, z, "spruce_fence");
  }
}

function cabin(ctx: BuildContext): void {
  const y = DECK + 1;
  ctx.fill({ x: -5, y, z: 2, w: 5, h: 3, d: 5 }, "calcite");
  ctx.fill({ x: -5, y, z: 2, w: 5, h: 1, d: 5 }, "spruce_planks");
  ctx.fill({ x: -4, y, z: 3, w: 3, h: 3, d: 3 }, ctx.AIR);
  for (const x of [-5, -1])
    for (const z of [2, 6]) ctx.fill({ x, y, z, w: 1, h: 3, d: 1 }, POST);
  // A curved copper roof, like an upturned boat.
  fitSolid(ctx, {
    bounds: [-6, y + 3, 1, 0, y + 5, 7],
    inside: (_x, py, z) =>
      (py - y - 3) / 2.1 < 1 - (Math.abs(z - MID - 0.5) / 3.6) ** 2,
    kit: cutCopper("waxed_oxidized"),
  });
  porthole(ctx, [-3, y + 1, 6], "front");
  ctx.set(-3, y + 1, 2, "glass_pane");
  ctx.set(-5, y + 1, MID, "glass_pane");
  ctx.fill({ x: -1, y, z: MID, w: 1, h: 2, d: 1 }, ctx.AIR);
  ctx.set(-1, y, MID, "spruce_door[facing=west,half=lower]");
  ctx.set(-1, y + 1, MID, "spruce_door[facing=west,half=upper]");
  ctx.set(-4, y, 3, "gray_bed[facing=west,part=head]");
  ctx.set(-3, y, 3, "gray_bed[facing=west,part=foot]");
  ctx.set(-4, y, 5, "cartography_table");
  ctx.set(-3, y, 5, "spruce_stairs[facing=south]");
  lantern(ctx, [-2, y + 2, MID], true);
}

export function gondola(ctx: BuildContext): void {
  booms(ctx, 4, 5);
  hull(ctx);
  cabin(ctx);
  for (const [x, y, z] of cellsIn([-4, DECK + 1, 1, 4, 4, 6])) {
    const corner = Math.abs(x) === 4 && (z === 1 || z === 6);
    if (corner && /air$|keep$|fence/u.test(ctx.get(x, y, z)))
      ctx.set(x, y, z, ctx.mat.axis(CHAIN, "y"));
  }
  const y = DECK + 1;
  ctx.set(1, DECK, MID + 1, "spruce_trapdoor[half=top,facing=south]");
  ctx.set(1, DECK - 1, MID + 1, "ladder[facing=north]");
  ctx.set(1, DECK - 2, MID + 1, "ladder[facing=north]");
  ctx.fill(
    { x: 1, y: DECK - 2, z: MID + 2, w: 1, h: 2, d: 1 },
    "dark_oak_planks",
  );
  ctx.set(-2, DECK - 2, MID, "chest[facing=east,type=single]");
  ctx.set(-2, DECK - 2, MID + 1, "hay_block[axis=y]");
  ctx.set(2, DECK - 2, MID - 1, "lantern[hanging=false]");
  ctx.set(5, y, MID, "stripped_dark_oak_log[axis=y]");
  lantern(ctx, [5, y + 1, MID], false);
  landing(ctx, { x: 2, z: MID - 1, bottom: y });
}
