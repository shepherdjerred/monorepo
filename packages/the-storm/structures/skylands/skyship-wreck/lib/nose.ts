/** Standing on her nose: a tower of a ship, climbed from deck to deck. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
  toLocal,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { drape, emblem, livery } from "./cloth.ts";
import { CHEST, crater, heap, litter, LOG, VAULT } from "./fittings.ts";
import { bare, decks, depthIn, hull, stow } from "./ship.ts";

const POSE: Pose = { at: [0, 10, 2], pitch: 78 };
/** Floor blocks of the levels laid across her, from the nose up. */
const LEVELS = [-1, 4, 9, 16] as const;

/** Planks laid across the ship at one height, wall to wall. */
function level(ctx: BuildContext, y: number, block: Material): void {
  for (const [x, , z] of cellsIn([-8, 0, -12, 8, 0, 9])) {
    const [u, v, w] = toLocal(POSE, x + 0.5, y + 0.5, z + 0.5);
    const edge = y === LEVELS[3] ? 0 : 0.7;
    const indoors = depthIn(u, v, w) > edge && (v < -0.5 || w < -4.8);
    if (indoors && bare(ctx, x, y, z)) ctx.set(x, y, z, block);
  }
}

function floors(ctx: BuildContext): void {
  const [forepeak, hold, berths, cabin] = LEVELS;
  level(ctx, forepeak, "coarse_dirt");
  level(ctx, hold, "spruce_planks");
  level(ctx, berths, "dark_oak_planks");
  level(ctx, cabin, (x, _y, z) =>
    (x + z) % 2 === 0 ? "dark_oak_planks" : "spruce_planks",
  );
  mastLadder(ctx, { x: -2, z: 0, top: hold, bottom: 0 }, LOG);
  mastLadder(ctx, { x: 2, z: -1, top: berths, bottom: hold + 1 }, LOG);
  mastLadder(ctx, { x: -2, z: -1, top: cabin, bottom: berths + 1 }, LOG);
}

/** The way in: planks stove in under the deck, beneath the cloth. */
function breach(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-1, 0, -1, 1, 2, 9]))
    if (!(y === 2 && x === 1)) ctx.set(x, y, z, ctx.AIR);
  for (const [x, , z] of cellsIn([-1, 0, 1, 1, 0, 9]))
    ctx.fill({ x, y: -2, z, w: 1, h: 2, d: 1 }, "coarse_dirt");
}

function rooms(ctx: BuildContext): void {
  // Forepeak: everything that was loose fell to the bottom.
  heap(
    ctx,
    [1, 0, -1],
    [
      [0, 0, 1],
      [0, -1, 2],
      [-1, -1, 1],
      [1, 0, 2],
    ],
  );
  lantern(ctx, [0, 3, 0], true);
  // Hold: one heap against the keel, and the hatch now a window.
  heap(
    ctx,
    [-2, 5, -3],
    [
      [0, 0, 3],
      [1, 0, 2],
      [2, 0, 1],
      [1, 1, 1],
    ],
  );
  ctx.set(0, 5, -2, CHEST);
  lantern(ctx, [-1, 8, 0], true);
  // Crew: two berths on the one floor that is level again.
  for (const [x, colour] of [
    [0, "orange"],
    [1, "cyan"],
  ] as const) {
    ctx.set(x, 10, -3, `${colour}_bed[part=head,facing=north]`);
    ctx.set(x, 10, -2, `${colour}_bed[part=foot,facing=north]`);
  }
  ctx.set(3, 10, 1, "crafting_table");
  lantern(ctx, [0, 15, -1], true);
  captain(ctx);
}

/** The cabin on end, its stern windows a skylight, the vault under the glass. */
function captain(ctx: BuildContext): void {
  const y = LEVELS[3] + 1;
  ctx.set(0, y, 2, VAULT.replace("south", "north"));
  for (const x of [-1, 1]) {
    stow(ctx, [x, y, 2], "dark_oak_planks");
    stow(ctx, [x, y + 1, 2], "candle[candles=3,lit=true]");
  }
  heap(
    ctx,
    [2, y, -4],
    [
      [0, 0, 1],
      [-1, 0, 2],
    ],
  );
  for (const [x, dy, z] of [
    [3, 0, -2],
    [3, 0, -1],
    [3, 1, -2],
  ] as const)
    stow(ctx, [x, y + dy, z], "bookshelf");
  stow(ctx, [3, y, 1], "cartography_table");
  stow(ctx, [-3, y, 1], "lectern[facing=east,has_book=false]");
  for (const [x, , z] of cellsIn([-1, 0, -2, 1, 0, 1]))
    stow(ctx, [x, y, z], "orange_carpet");
  beam(ctx, [-4, y + 4, 0], [4, y + 4, 0], LOG);
  lantern(ctx, [0, y + 3, 0], true);
}

/** Height of the mast, which now lies level, along its length. */
const ridge = (z: number): number => 11 + (z - 2) * 0.14;

/** The mast sticks straight out, and the gas bag hangs over it like a tent. */
function tent(ctx: BuildContext): void {
  drape(
    ctx,
    (x, z) => {
      const torn = z > 16 - Math.abs(x) * 0.25 + Math.sin(x * 1.7) * 1.2;
      if (torn || z < 4 || Math.abs(x) > 11) return null;
      const h =
        ridge(z) + 1 - 1.02 * Math.abs(x) ** 1.06 + Math.sin(z * 1.1) * 0.4;
      return h < -0.5 ? -1 : Math.max(0, h);
    },
    (x, y, z) => {
      const star = emblem(z - 10, (y - 6) * 1.2);
      return star !== null && Math.abs(x) > 1 ? star : livery(y + 1);
    },
  );
  beam(ctx, [0, 11, 1], [0, 13, 17], LOG);
  beam(ctx, [-3, 13, 17], [3, 13, 17], "stripped_spruce_log");
  for (const x of [-5, 5])
    beam(ctx, [x, 0, 17], [Math.sign(x), 13, 17], "stripped_spruce_log");
  lantern(ctx, [0, 11, 9], true);
}

export function onNose(ctx: BuildContext): void {
  hull(ctx, POSE, () => true);
  // The deck has burst where the cabin was, so the top is one tall room.
  decks(ctx, POSE, (_u, v, w) => v > -5 && (v > 1 || w > -5.5));
  floors(ctx);
  breach(ctx);
  rooms(ctx);
  tent(ctx);
  porthole(ctx, [0, 20, 4], "front", "yellow_stained_glass");
  crater(ctx, [0, -2], [10, 8, 1]);
  litter(ctx, [
    [-7, 12, "barrel[facing=west]"],
    [8, -12, "dark_oak_log[axis=x]"],
    [9, -12, "dark_oak_log[axis=x]"],
    [-11, -8, "waxed_oxidized_cut_copper_slab[type=bottom]"],
    [12, 2, "orange_wool"],
    [-10, -3, "stripped_spruce_log[axis=z]"],
    [-10, -2, "stripped_spruce_log[axis=z]"],
  ]);
}
