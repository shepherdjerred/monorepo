/** Keel up: her hold is a long hall, and the cabin lies under its floor. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { drape, emblem, hoop, livery } from "./cloth.ts";
import { CHEST, crater, heap, litter, LOG, VAULT } from "./fittings.ts";
import { CABIN, decks, hull, inner, jag, stow } from "./ship.ts";

const POSE: Pose = { at: [-4, -1, 0], roll: 180 };
/** The deck is the floor now: its upper face, and the first air over it. */
const FLOOR = 1;

/** Frames standing in the hall like the ribs of a church. */
function ribs(ctx: BuildContext): void {
  for (const at of [-10, -5, 0, 5, 10])
    inner(
      ctx,
      POSE,
      (u, v, w) => {
        if (Math.abs(w - at) > 0.5 || v > -1.5) return false;
        return Math.abs(u) > 3.4 || v < -6;
      },
      { full: "dark_oak_log[axis=y]" },
    );
}

function hall(ctx: BuildContext): void {
  const x = POSE.at[0];
  // The side stove in, under the cloth.
  for (const [cx, y, z] of cellsIn([x + 2, FLOOR, 1, x + 7, FLOOR + 2, 4]))
    if (!(y === FLOOR + 2 && (z === 1 || z === 4))) ctx.set(cx, y, z, ctx.AIR);
  for (let z = 1; z <= 4; z += 1)
    ctx.set(x + 6, 0, z, "dark_oak_stairs[facing=west]");
  heap(
    ctx,
    [x - 3, FLOOR, 7],
    [
      [0, 0, 2],
      [0, 1, 3],
      [1, 1, 1],
      [0, -1, 1],
    ],
  );
  heap(
    ctx,
    [x + 2, FLOOR, 8],
    [
      [0, 0, 1],
      [0, 1, 2],
      [-1, 1, 1],
    ],
  );
  ctx.set(x, FLOOR, 11, CHEST);
  // Someone lived here a while.
  ctx.set(x - 2, FLOOR, 1, "campfire[lit=false]");
  ctx.set(x - 3, FLOOR, 2, "stripped_spruce_log[axis=x]");
  ctx.set(x - 3, FLOOR, -2, "orange_bed[part=head,facing=north]");
  ctx.set(x - 3, FLOOR, -1, "orange_bed[part=foot,facing=north]");
  for (const z of [-7, 2, 9]) {
    beam(ctx, [x - 4, FLOOR + 4, z], [x + 4, FLOOR + 4, z], LOG);
    lantern(ctx, [x, FLOOR + 3, z], true);
  }
  // The boiler hangs from what was its floor.
  for (const [dx, , dz] of cellsIn([-1, 0, -5, 1, 0, -3]))
    ctx.fill(
      { x: x + dx, y: FLOOR + 4, z: dz, w: 1, h: 2, d: 1 },
      dx === 0 ? "waxed_copper_block" : "waxed_cut_copper",
    );
}

/** The cabin, upside down in the earth under the stern. */
function cabin(ctx: BuildContext): void {
  const [x] = POSE.at;
  const low = FLOOR - 5;
  inner(
    ctx,
    POSE,
    (_u, v, w) => Math.abs(w - CABIN.to) < 0.5 && v > -0.6 && v < 3.6,
    { full: "dark_oak_planks" },
  );
  mastLadder(ctx, { x: x + 2, z: -8, top: FLOOR - 1, bottom: low }, LOG);
  ctx.set(x, low, -12, VAULT);
  for (const dx of [-1, 1]) {
    ctx.set(x + dx, low, -12, "dark_oak_planks");
    ctx.set(x + dx, low + 1, -12, "candle[candles=3,lit=true]");
  }
  // His table, still screwed to the floor overhead.
  for (const dz of [-11, -10])
    ctx.set(x - 2, low + 3, dz, "dark_oak_stairs[facing=west,half=top]");
  stow(ctx, [x + 3, low, -11], "bookshelf");
  stow(ctx, [x + 3, low, -10], "bookshelf");
  stow(ctx, [x - 3, low, -8], "lectern[facing=east,has_book=false]");
  lantern(ctx, [x + 3, low + 1, -11], false);
}

const DOME = { x: 4, z: -1, r: 14, long: 17 };
const girth = (z: number): number =>
  DOME.r * Math.sqrt(Math.max(0, 1 - ((z - DOME.z) / DOME.long) ** 2));

/** The gas bag, half full of nothing, over her side. */
function bag(ctx: BuildContext): void {
  drape(
    ctx,
    (x, z) => {
      const off = x - DOME.x;
      const r = girth(z);
      const open = off < -7 + jag(z, 2) * 1.5;
      const door = off > 6 && Math.abs(z - 4) < 2.5;
      if (open || door) return null;
      if (Math.abs(off) >= r) return -1;
      return Math.sqrt(r * r - off * off) - 0.5;
    },
    (x, y, z) => {
      const star = emblem(z + 4, y - 7.5);
      return star !== null && x > DOME.x + 4 ? star : livery(y + 1);
    },
  );
  for (const z of [-13, -8, -2, 8, 13])
    hoop(ctx, { at: [DOME.x, 0, z], r: girth(z) - 0.5, from: -15, to: 195 });
}

export function capsized(ctx: BuildContext): void {
  hull(ctx, POSE, () => true);
  decks(ctx, POSE, (_u, v) => v > -5);
  ribs(ctx);
  hall(ctx);
  cabin(ctx);
  bag(ctx);
  porthole(ctx, [POSE.at[0], FLOOR + 2, 14], "front", "yellow_stained_glass");
  crater(ctx, [-4, 15], [6, 4, 1]);
  litter(ctx, [
    [-14, 4, "barrel[facing=west]"],
    [-13, -6, "dark_oak_log[axis=z]"],
    [-13, -5, "dark_oak_log[axis=z]"],
    [-15, -2, "waxed_oxidized_cut_copper_slab[type=bottom]"],
    [12, 9, "barrel[facing=up]"],
  ]);
}
