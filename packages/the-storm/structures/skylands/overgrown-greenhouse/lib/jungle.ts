/** What grows in the glasshouses, and how it breaks them. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export const RIB = "waxed_oxidized_cut_copper";
export const GLASS = "glass";
export const BASE = "mossy_stone_bricks";
const LEAF = "jungle_leaves[persistent=true]";
const LUSH = "azalea_leaves[persistent=true]";

const SIDES = [
  [1, 0, "west"],
  [-1, 0, "east"],
  [0, 1, "north"],
  [0, -1, "south"],
] as const;

/**
 * Knocks panes out round `middle`, and here and there elsewhere. Only glass
 * goes: the ribs hold.
 */
export function breakGlass(
  ctx: BuildContext,
  bounds: Bounds,
  middle: Cell,
  reach: number,
): void {
  for (const [x, y, z] of cellsIn(bounds)) {
    if (ctx.get(x, y, z) !== `minecraft:${GLASS}`) continue;
    const far = Math.hypot(x - middle[0], y - middle[1], z - middle[2]);
    const luck = ctx.noise(x * 3 + y * 5, z * 3 - y * 4, { scale: 3 });
    if (far < reach * (0.6 + luck * 0.7) || luck > 0.68)
      ctx.set(x, y, z, ctx.AIR);
  }
}

/** A clump of leaves that grows round whatever is already there. */
export function clump(
  ctx: BuildContext,
  [cx, cy, cz]: Cell,
  [r, up]: readonly [number, number],
  through = false,
): void {
  const reach = Math.ceil(r);
  const rise = Math.ceil(up);
  for (const [dx, dy, dz] of cellsIn([
    -reach,
    -rise,
    -reach,
    reach,
    rise,
    reach,
  ])) {
    const [x, y, z] = [cx + dx, cy + dy, cz + dz];
    const d = (dx / r) ** 2 + (dy / up) ** 2 + (dz / r) ** 2;
    const rough = ctx.noise(x * 3 + y * 4, z * 3 - y * 5, { scale: 2.5 });
    if (d > 0.65 + rough * 0.6) continue;
    const here = ctx.get(x, y, z);
    const room = here === ctx.KEEP || here === ctx.AIR;
    if (room || (through && here.includes("glass")))
      ctx.set(x, y, z, rough > 0.55 ? LUSH : LEAF);
  }
}

/** A jungle tree from the floor up through the roof. */
export function jungleTree(
  ctx: BuildContext,
  [x, z]: readonly [number, number],
  top: number,
  spread: number,
): void {
  beam(ctx, [x, -1, z], [x, top, z], "jungle_wood");
  beam(ctx, [x + 1, -1, z], [x + 1, top - 2, z], "jungle_wood");
  for (const [dx, dz] of [
    [-1, 0],
    [0, 1],
    [2, 0],
    [1, -1],
  ] as const)
    ctx.fill(
      { x: x + dx, y: 0, z: z + dz, w: 1, h: 1 + ((dx + 3) % 2), d: 1 },
      "jungle_wood",
    );
  const low = top - 2;
  beam(ctx, [x, low - 2, z], [x - spread + 2, low, z + 1], "jungle_wood");
  beam(ctx, [x + 1, low - 2, z], [x + spread - 1, low, z - 1], "jungle_wood");
  clump(ctx, [x, top, z], [spread, 2.4], true);
  clump(ctx, [x - spread + 2, low, z + 1], [3, 1.8], true);
  clump(ctx, [x + spread - 1, low, z - 1], [3, 1.8], true);
}

/** Vines down the sides of everything solid, where noise says so. */
export function vines(ctx: BuildContext, bounds: Bounds, much: number): void {
  for (const [x, y, z] of cellsIn(bounds)) {
    const here = ctx.get(x, y, z);
    if (here !== ctx.KEEP && here !== ctx.AIR) continue;
    if (ctx.noise(x * 4 + 50, z * 4, { scale: 3, salt: 7 }) > much) continue;
    const side = SIDES.find(([dx, dz]) =>
      /cut_copper$|leaves|stone_bricks$|jungle_wood/u.test(
        ctx.get(x + dx, y, z + dz),
      ),
    );
    if (side === undefined) continue;
    const face = { west: "east", east: "west", north: "south", south: "north" }[
      side[2]
    ];
    ctx.set(x, y, z, `vine[${face}=true]`);
  }
}

/** A raised bed of ferns and flowers behind a kerb. */
export function bed(
  ctx: BuildContext,
  at: { x: number; z: number; w: number; d: number },
  plants: readonly string[],
): void {
  const { x, z, w, d } = at;
  for (const [cx, , cz] of cellsIn([x, 0, z, x + w - 1, 0, z + d - 1])) {
    const pick = Math.floor(
      ctx.noise(cx * 7, cz * 7, { scale: 2, salt: 5 }) * plants.length * 1.6,
    );
    ctx.set(cx, 0, cz, "moss_block");
    const plant = plants[pick % (plants.length + 1)];
    if (plant !== undefined) ctx.set(cx, 1, cz, plant);
  }
}

/** Creeping moss over the floor `at` y = -1, and sprouts between the slabs. */
export function mossFloor(
  ctx: BuildContext,
  bounds: Bounds,
  floor: string,
): void {
  for (const [x, , z] of cellsIn(bounds)) {
    const wet = ctx.noise(x * 2 + 9, z * 2, { scale: 3, salt: 2 });
    const stone = wet > 0.5 ? "mossy_cobblestone" : floor;
    ctx.set(x, -1, z, wet > 0.58 ? "moss_block" : stone);
  }
}

/** Sprouts on the moss that nothing stands on. */
export function sprouts(ctx: BuildContext, bounds: Bounds): void {
  for (const [x, , z] of cellsIn(bounds)) {
    if (ctx.get(x, -1, z) !== "minecraft:moss_block") continue;
    if (ctx.get(x, 0, z) !== ctx.AIR) continue;
    const luck = ctx.noise(x * 9, z * 9, { scale: 2, salt: 8 });
    if (luck > 0.55) ctx.set(x, 0, z, "fern");
    else if (luck > 0.47) ctx.set(x, 0, z, "moss_carpet");
  }
}
