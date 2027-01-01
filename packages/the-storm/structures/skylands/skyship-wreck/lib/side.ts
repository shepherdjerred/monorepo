/** On her side, the gas bag still tied alongside as one long tent. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
  mastLadder,
  porthole,
  toLocal,
  type Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { drape, emblem, hoop, livery } from "./cloth.ts";
import { CHEST, crater, heap, litter, LOG, VAULT } from "./fittings.ts";
import {
  beamAt,
  CABIN,
  decks,
  depthIn,
  hull,
  inner,
  jag,
  stow,
  type Part,
} from "./ship.ts";

/** Her right side is up, so her deck is a wall that looks left. */
const POSE: Pose = { at: [3, 4, -1], roll: 90 };
const [DX, , DZ] = POSE.at;
/** Height of the walk along the deck, through the hatch. */
const WALK = 3;

/** A level floor over the curve of her lower side. */
function footing(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([DX - 3, 0, DZ - 14, DX + 7, 0, DZ + 8]))
    for (const y of [-1, 0])
      if (ctx.get(x, y, z) === ctx.AIR)
        ctx.set(
          x,
          y,
          z,
          y === 0 && x > DX + 1 ? "spruce_planks" : "dark_oak_planks",
        );
}

function hold(ctx: BuildContext): void {
  for (const at of [-9, -4, 1, 5])
    inner(
      ctx,
      POSE,
      (u, v, w) => Math.abs(w - at) < 0.5 && v < -1.5 && (v < -5.6 || u > 4),
      { full: "dark_oak_log[axis=y]" },
    );
  heap(
    ctx,
    [DX + 4, 1, DZ + 5],
    [
      [0, 0, 3],
      [0, 1, 2],
      [0, -1, 4],
      [-1, 0, 1],
      [0, -2, 1],
    ],
  );
  heap(
    ctx,
    [DX + 2, 1, DZ - 4],
    [
      [0, 0, 1],
      [0, -1, 2],
      [1, -1, 3],
    ],
  );
  stow(ctx, [DX + 3, 1, DZ - 9], CHEST);
  // Up a fallen spar to the hatch, now a door in the wall.
  mastLadder(ctx, { x: DX + 3, z: DZ + 2, top: WALK, bottom: 1 }, LOG);
  for (const [x, , z] of cellsIn([DX + 1, 0, DZ + 1, DX + 4, 0, DZ + 4]))
    stow(ctx, [x, WALK, z], "spruce_planks");
  for (const z of [DZ - 6, DZ + 1, DZ + 6]) {
    beam(ctx, [DX + 2, 8, z], [DX + 5, 8, z], LOG);
    lantern(ctx, [DX + 3, 7, z], true);
  }
}

/** The mast lies out from the deck, planked over for a walk to the cabin. */
function walk(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([DX - 2, WALK, DZ - 6, DX, WALK, DZ + 4])) {
    stow(ctx, [x, WALK, z], "spruce_planks");
    if (x === DX - 2 && z > DZ - 5) stow(ctx, [x, WALK + 1, z], "spruce_fence");
  }
  for (const z of [DZ - 5, DZ, DZ + 4])
    for (let y = WALK - 1; y >= 0; y -= 1)
      stow(ctx, [DX - 2, y, z], "stripped_spruce_log[axis=y]");
  for (const x of [DX - 1, DX])
    stow(ctx, [x, WALK + 1, DZ + 4], "spruce_fence");
  beam(ctx, [DX - 3, WALK, DZ - 1], [-15, WALK - 2, DZ - 1], LOG);
}

function cabin(ctx: BuildContext): void {
  inner(
    ctx,
    POSE,
    (_u, v, w) => Math.abs(w - CABIN.to) < 0.5 && v > -0.6 && v < 3.6,
    { full: "dark_oak_planks" },
  );
  const z = DZ + CABIN.to;
  // The hull narrows aft, so the floor here lies a step higher, over the glass.
  for (const [x, y, cz] of cellsIn([DX - 4, 1, z - 8, DX, 2, z - 1])) {
    const [u, v, w] = toLocal(POSE, x + 0.5, y + 0.5, cz + 0.5);
    if (depthIn(u, v, w) < (y === 1 ? 0 : 0.8)) continue;
    if (y > 1 && (x < DX - 3 || cz < DZ - 12)) continue;
    ctx.set(x, y, cz, y === 1 ? "spruce_planks" : ctx.AIR);
  }
  for (const y of [WALK + 1, WALK + 2]) ctx.set(DX - 1, y, z, ctx.AIR);
  ctx.set(DX - 1, WALK, z, "spruce_planks");
  ctx.fill(
    { x: DX - 1, y: 2, z: z - 1, w: 1, h: WALK - 1, d: 1 },
    "ladder[facing=north]",
  );
  ctx.set(DX - 1, 2, z - 6, VAULT);
  for (const x of [DX - 2, DX]) {
    stow(ctx, [x, 2, z - 6], "dark_oak_planks");
    stow(ctx, [x, 3, z - 6], "candle[candles=3,lit=true]");
  }
  stow(ctx, [DX, 2, z - 3], "cartography_table");
  stow(ctx, [DX, 2, z - 4], "bookshelf");
  stow(ctx, [DX - 2, 2, z - 2], "lectern[facing=north,has_book=false]");
  beam(ctx, [DX - 3, 7, z - 4], [DX + 1, 7, z - 4], LOG);
  lantern(ctx, [DX - 1, 6, z - 4], true);
}

const BAG = { x: -7, r: 10, high: 10 };

/** Half width of the bag along its length. */
const width = (z: number): number =>
  BAG.r * Math.max(0, 1 - ((z + 2) / 19) ** 4) ** 0.5;

/** The bag: an arch of cloth from the ground up to her upper rail. */
function bag(ctx: BuildContext): void {
  drape(
    ctx,
    (x, z) => {
      const aboard = x - DX + jag(z, x) * 0.6;
      const side = beamAt(DX - x, z - DZ);
      if (x >= DX)
        return aboard > 4 || side < 0 || z > 6 ? null : DX + 2 + side;
      const off = Math.min(0, x - BAG.x);
      const torn = z > 13 + jag(x, 3) || (z > -2 && z < 3 && x < -11);
      if (torn) return null;
      const t = off / width(z);
      if (!(Math.abs(t) < 1)) return -1;
      const sag = 0.9 * Math.sin(((z + 20) * Math.PI) / 6) ** 2;
      const slack =
        1.4 * Math.sin((Math.PI * Math.max(0, x - BAG.x)) / (DX - BAG.x));
      const end = Math.sqrt(Math.max(0, 1 - ((z + 2) / 18) ** 6));
      return (BAG.high + 1) * end * Math.sqrt(1 - t * t) - sag - slack;
    },
    (x, y, z) => {
      const star = emblem(z + 8, y - 5.5);
      return star !== null && x < -12 ? star : livery(y + 1);
    },
  );
  for (const z of [-14, -8, -2, 4, 10])
    hoop(ctx, { at: [BAG.x, 0, z], r: width(z) + 0.4, from: 60, to: 200 });
}

/** Only the splinters that run with the planking are left at the break. */
const torn: Part = (u, v, w) => w < 8 + jag(u, Math.round(v / 2));

export function onSide(ctx: BuildContext): void {
  hull(ctx, POSE, torn);
  decks(ctx, POSE, (u, v, w) => v > -5 && torn(u, v, w));
  footing(ctx);
  hold(ctx);
  walk(ctx);
  cabin(ctx);
  bag(ctx);
  porthole(ctx, [DX - 1, WALK + 5, DZ + CABIN.to], "z", "yellow_stained_glass");
  crater(ctx, [6, 12], [6, 5, 1]);
  // Earth she pushed up in front of her: the step into the hold.
  for (const [x, , z] of cellsIn([DX, 0, DZ + 8, DX + 3, 0, DZ + 10]))
    if (z < DZ + 10 || x % 2 === 0) stow(ctx, [x, 0, z], "coarse_dirt");
  litter(ctx, [
    [13, 14, "dark_oak_log[axis=z]"],
    [13, 15, "dark_oak_log[axis=z]"],
    [15, 5, "barrel[facing=east]"],
    [14, -9, "waxed_oxidized_cut_copper_slab[type=bottom]"],
    [-14, 15, "orange_wool"],
  ]);
}
