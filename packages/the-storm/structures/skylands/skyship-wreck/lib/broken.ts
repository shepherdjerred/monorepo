/** Broken in two: the stern upright, the bow thrown clear, the hold open. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { drape, emblem, hoop, livery } from "./cloth.ts";
import { CHEST, crater, heap, litter, LOG, VAULT } from "./fittings.ts";
import {
  CABIN,
  decks,
  hull,
  inner,
  jag,
  stow,
  toWorld,
  type Part,
} from "./ship.ts";

const STERN_POSE: Pose = { at: [6, 3, -3] };
const BOW_POSE: Pose = { at: [-4, 2, 3], yaw: 20, pitch: -13, roll: -9 };

/** Which side of the break each half of her is. */
const aft: Part = (u, v, w) => w < jag(u, v);
const fore: Part = (u, v, w) => w > 2 + jag(v, u);

/** The stern half, level: hold below, cabin over it, a broken mast. */
function sternHalf(ctx: BuildContext): void {
  const pose = STERN_POSE;
  hull(ctx, pose, aft);
  decks(ctx, pose, aft);
  const [x, y, z] = pose.at;
  // The bulkhead before the cabin, its door nailed up from inside.
  inner(
    ctx,
    pose,
    (_u, v, w) => Math.abs(w - CABIN.to) < 0.5 && v > -0.6 && v < 3.6,
    { full: "dark_oak_planks" },
  );
  porthole(ctx, [x, y + 2, z + CABIN.to], "z", "yellow_stained_glass");
  // The main mast, snapped off over the deck.
  beam(ctx, [x, y - 5, z - 3], [x, y + 9, z - 3], LOG);
  beam(ctx, [x - 4, y + 7, z - 3], [x + 5, y + 7, z - 3], LOG);
  mastLadder(ctx, { x, z: z - 2, top: y - 1, bottom: y - 5 }, LOG);
}

function sternRooms(ctx: BuildContext): void {
  const [x, y, z] = STERN_POSE.at;
  const hold = y - 5;
  // The boiler, and the ladder behind it up into the cabin.
  for (const [dx, block] of [
    [-1, "waxed_cut_copper"],
    [0, "waxed_copper_block"],
    [1, "waxed_cut_copper"],
  ] as const)
    for (const dy of [0, 1]) stow(ctx, [x + dx, hold + dy, z - 7], block);
  ctx.set(x, hold, z - 6, "furnace[facing=south,lit=false]");
  mastLadder(ctx, { x: x + 2, z: z - 9, top: y - 1, bottom: hold }, LOG);
  heap(
    ctx,
    [x - 3, hold, z - 4],
    [
      [0, 0, 2],
      [0, 1, 1],
      [0, -1, 3],
      [1, -1, 1],
      [0, -2, 1],
    ],
  );
  heap(
    ctx,
    [x + 3, hold, z - 3],
    [
      [0, 0, 1],
      [0, -1, 2],
      [0, -2, 1],
    ],
  );
  lantern(ctx, [x + 3, hold + 1, z - 3], false);
  lantern(ctx, [x - 2, y - 2, z - 9], true);
  // The captain's cabin: everything still in its place.
  ctx.set(x, y, z - 12, VAULT);
  for (const dx of [-1, 1]) {
    ctx.set(x + dx, y, z - 12, "dark_oak_planks");
    ctx.set(x + dx, y + 1, z - 12, "candle[candles=3,lit=true]");
  }
  ctx.set(x - 2, y, z - 11, "cyan_bed[part=head,facing=north]");
  ctx.set(x - 2, y, z - 10, "cyan_bed[part=foot,facing=north]");
  ctx.set(x - 3, y, z - 8, "cartography_table");
  ctx.set(x + 3, y, z - 7, "bookshelf");
  ctx.set(x + 3, y + 1, z - 7, "bookshelf");
  ctx.set(x - 1, y, z - 7, "lectern[facing=north,has_book=false]");
  for (let dz = -11; dz <= -8; dz += 1)
    for (const dx of [-1, 0]) stow(ctx, [x + dx, y, z + dz], "orange_carpet");
  lantern(ctx, [x, y + 3, z - 9], true);
}

/** The bow half, thrown on its shoulder with its nose in the air. */
function bowHalf(ctx: BuildContext): void {
  const pose = BOW_POSE;
  hull(ctx, pose, fore);
  decks(ctx, pose, fore);
  ctx.set(...toWorld(pose, [0, -5, 11]), CHEST);
  ctx.set(...toWorld(pose, [2, -5, 9]), "barrel[facing=up]");
  ctx.set(...toWorld(pose, [-2, -5, 9]), "orange_wool");
}

/** Middle and half width of the fallen bag along its length. */
const middle = (z: number): number => -12 + (z + 16) * 0.08;
const girth = (z: number): number => 7 * Math.sqrt(1 - ((z + 7) / 13) ** 2);

/** The gas bag's hoops, lying where the wind rolled them. */
function bones(ctx: BuildContext): void {
  drape(
    ctx,
    (x, z) => {
      const r = girth(z);
      const torn = z > -5 + jag(x, 0) * 2 || z < -15;
      const off = x - middle(z);
      if (torn || off > 4 + jag(z, 1)) return null;
      if (Math.abs(off) >= r) return -1;
      return Math.sqrt(r * r - off * off) - 0.5;
    },
    (x, y, z) =>
      emblem(z + 10, y - 3.5) !== null && x < -13
        ? (emblem(z + 10, y - 3.5) ?? "white_wool")
        : livery(y + 1),
  );
  for (const [i, z] of [-15, -11, -7, -3, 1].entries())
    hoop(ctx, {
      at: [Math.round(middle(z)), 0, z],
      r: girth(z),
      lean: i * 0.6,
      to: i === 4 ? 130 : 200,
      from: -20,
    });
}

export function broken(ctx: BuildContext): void {
  sternHalf(ctx);
  bowHalf(ctx);
  crater(ctx, [2, 0], [9, 6, 2]);
  sternRooms(ctx);
  bones(ctx);
  litter(ctx, [
    [13, 3, "stripped_spruce_log[axis=x]"],
    [14, 3, "stripped_spruce_log[axis=x]"],
    [10, 8, "waxed_oxidized_cut_copper_slab[type=bottom]"],
    [12, 10, "dark_oak_slab[type=bottom]"],
    [-13, 6, "barrel[facing=west]"],
    [-12, 9, "dark_oak_log[axis=z]"],
    [-12, 10, "dark_oak_log[axis=z]"],
    [8, 13, "orange_wool"],
  ]);
}
