/** Hull, decks, cabin, rudder and rigging of the airship. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { cabin, cabinSide } from "./cabin.ts";
import { drive } from "./drive.ts";
import { ENV } from "./envelope.ts";
import { hold } from "./hold.ts";
import {
  BOW,
  breadth,
  CABIN,
  hollow,
  inHull,
  sheer,
  STERN,
} from "./hull-shape.ts";
import { empty, type Style } from "./style.ts";

// Where the sheer steps, the next frame is lower; that is not a wall.
const along = (x: number, y: number, z: number): boolean =>
  inHull(x, Math.min(y, sheer(z) - 0.05), z);

/** The hull's shell, a little over a block thick and open at the top. */
const inShell = (x: number, y: number, z: number): boolean =>
  inHull(x, y, z) &&
  !(
    inHull(x + 1.2, y, z) &&
    inHull(x - 1.2, y, z) &&
    inHull(x, y - 1.2, z) &&
    along(x, y, z + 1.2) &&
    along(x, y, z - 1.2)
  );

const CREAM: Kit = { full: "smooth_quartz" };
const TEAL: Kit = { full: "waxed_oxidized_cut_copper" };

/** Planes of the hull's frames. */
const FRAMES = new Set([-12, -7, -2, 7, 11]);

/** Planking by height: an oak rail, teal and cream strakes, then spruce to oak. */
function strake(s: Style, x: number, y: number, z: number): Kit {
  // Above the turn of the bilge the planks stand upright, so only blocks fit.
  const rail: Kit = { full: s.oak.full };
  const aft = z <= CABIN.to;
  if (aft && y >= 1 && y <= 3) return cabinSide(s, x, y, z);
  if (aft && y === 4) return TEAL;
  const line = aft ? 1 : Math.floor(sheer(z + 0.5));
  if (y >= line) return rail;
  if (y === line - 1) return TEAL;
  if (y === line - 2) return CREAM;
  // Frames show as dark bands from below, where the pier looks up at her.
  if (y < -5 || FRAMES.has(z)) return s.oak;
  return y < -3 ? s.spruce : { full: s.spruce.full };
}

export function hull(ctx: BuildContext, s: Style): void {
  fitSolid(ctx, {
    bounds: [-7, -8, STERN - 1, 7, 6, BOW + 1],
    inside: inShell,
    kit: (x, y, z) => strake(s, x, y, z),
  });
  floors(ctx);
  keel(ctx, s);
  bulwarkRail(ctx);
  decks(ctx, s);
  cabin(ctx, s);
  hold(ctx, s);
  waterways(ctx);
  drive(ctx, s);
  rudder(ctx, s);
  gangway(ctx, s);
}

/** Bilge, hold floor and main deck. */
function floors(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-6, -7, STERN, 6, -5, BOW]))
    if (hollow(ctx, x, y, z))
      ctx.set(x, y, z, y === -5 ? "spruce_planks" : "dark_oak_planks");
  for (const [x, y, z] of cellsIn([-6, -1, STERN, 6, -1, BOW]))
    if (hollow(ctx, x, y, z)) {
      const seam = (x + 20) % 4 === 0;
      ctx.set(x, y, z, seam ? "stripped_spruce_wood[axis=z]" : "spruce_planks");
    }
}

/** Deck planks over the inner edge of the cream strake, seen from on board. */
function waterways(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-6, -1, CABIN.to + 1, 6, 0, BOW])) {
    if (!ctx.get(x, y, z).includes("smooth_quartz")) continue;
    const outboard = !empty(ctx, x + Math.sign(x), y, z);
    if (outboard && empty(ctx, x, y + 1, z)) ctx.set(x, y, z, "spruce_planks");
  }
}

/** A fence on the bulwark wherever it is low. Call before furnishing decks. */
function bulwarkRail(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-6, 1, CABIN.to + 1, 6, 2, 17])) {
    const deck = z < 12 ? 0 : 1;
    if (y <= deck) continue;
    if (Math.abs(x) < 3 || !empty(ctx, x, y, z)) continue;
    // Beside the cabin ladders a fence would be a step over the side.
    if (z === CABIN.to + 1 && Math.abs(x) < 5) continue;
    const strakeBelow =
      !empty(ctx, x, y - 1, z) && !ctx.get(x, y - 1, z).includes("fence");
    if (strakeBelow) ctx.set(x, y, z, "spruce_fence");
  }
}

/** The foremost cell of the hull on the centre line at a height, if any. */
function stemAt(y: number): number | null {
  for (let z = BOW + 2; z >= 10; z -= 1)
    if (inHull(0.5, y + 0.5, z + 0.5)) return z;
  return null;
}

/** Keel, stem and a raking bowsprit with a copper prow. */
function keel(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  // The keel is shod in copper, bright where a frame crosses it.
  for (let z = -15; z <= 13; z += 1)
    ctx.set(
      0,
      -8,
      z,
      FRAMES.has(z) ? "waxed_copper_block" : "waxed_cut_copper",
    );
  for (let y = -8; y <= 6; y += 1) {
    const z = stemAt(y);
    if (z === null) continue;
    ctx.set(0, y, z + 1, mat.axis(s.dark, "y"));
    ctx.set(0, y, z, mat.axis(s.dark, "y"));
  }
  for (const [y, z] of [
    [5, 20],
    [5, 21],
    [5, 22],
    [6, 22],
    [6, 23],
    [6, 24],
    [7, 24],
    [7, 25],
    [7, 26],
    [8, 26],
    [8, 27],
  ] as const)
    ctx.set(0, y, z, mat.axis(s.dark, "z"));
  ctx.set(0, 9, 27, "waxed_copper_block");
}

function decks(ctx: BuildContext, s: Style): void {
  forecastle(ctx);
  deckGear(ctx, s);
  hatch(ctx);
}

/** Forecastle, one step up; its bulwark already sweeps with the sheer. */
function forecastle(ctx: BuildContext): void {
  const step = ctx.mat.stairs("spruce_stairs", { ascend: "front" });
  for (const [x, y, z] of cellsIn([-6, 0, 12, 6, 0, BOW]))
    if (hollow(ctx, x, y, z))
      ctx.set(x, y, z, z === 12 ? step : "spruce_planks");
}

/** Capstan with its seats, and water butts. */
function deckGear(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  ctx.set(0, 1, 15, mat.axis(s.dark, "y"));
  s.stand(0, 2, 15);
  for (const [x, z] of [
    [-1, 15],
    [1, 15],
  ] as const)
    ctx.set(
      x,
      1,
      z,
      mat.block("spruce_stairs", { facing: x < 0 ? "east" : "west" }),
    );
  for (const [x, z] of [
    [3, 9],
    [3, 10],
    [-3, 10],
  ] as const)
    ctx.set(x, 0, z, "barrel[facing=up]");
  ctx.set(3, 1, 10, "barrel[facing=up]");
}

/** Railed hatch and the stair down to the hold. */
function hatch(ctx: BuildContext): void {
  const { mat } = ctx;
  for (let i = 0; i < 4; i += 1) {
    ctx.clear({ x: -1, y: -1, z: 2 + i, w: 2, h: 1, d: 1 });
    for (const x of [-1, 0]) {
      ctx.set(
        x,
        -1 - i,
        2 + i,
        mat.stairs("spruce_stairs", { ascend: "back" }),
      );
      for (let y = -2 - i; y >= -4; y -= 1)
        ctx.set(x, y, 2 + i, "spruce_planks");
    }
  }
  for (let z = 2; z <= 6; z += 1)
    for (const x of [-2, 1]) ctx.set(x, 0, z, "spruce_fence");
  for (const x of [-1, 0]) ctx.set(x, 0, 6, "spruce_fence");
}

/** Rudder behind the stern post. */
function rudder(ctx: BuildContext, s: Style): void {
  for (const [x, y, z] of cellsIn([0, -6, -23, 0, 1, -15])) {
    const aft = -19.5 - (y + 6) * 0.45;
    const clear = empty(ctx, x, y, z) && !inHull(0.5, y + 0.5, z + 0.5);
    if (!clear || z < aft) continue;
    const edge = z - 1 < aft || y === -6 || y === 1;
    ctx.set(
      x,
      y,
      z,
      edge ? ctx.mat.axis(s.dark, "y") : "waxed_oxidized_cut_copper",
    );
  }
}

/** Gangway to port: level at the rail, two steps down to the pier. */
function gangway(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const side = -6;
  for (let z = -2; z <= 0; z += 1) {
    for (let x = side + 1; x >= side; x -= 1)
      ctx.clear({ x, y: 0, z, w: 1, h: 3, d: 1 });
    ctx.set(side + 1, -1, z, "spruce_planks");
    ctx.set(side, -1, z, "spruce_planks");
    ctx.set(side - 1, -1, z, mat.stairs("spruce_stairs", { ascend: "right" }));
    ctx.set(
      side - 1,
      -2,
      z,
      mat.stairs("spruce_stairs", { ascend: "left", half: "top" }),
    );
    ctx.set(side - 2, -2, z, mat.stairs("spruce_stairs", { ascend: "right" }));
    ctx.set(
      side - 2,
      -3,
      z,
      mat.stairs("spruce_stairs", { ascend: "left", half: "top" }),
    );
    ctx.set(side - 3, -3, z, "spruce_planks");
    ctx.set(side - 4, -3, z, "spruce_planks");
  }
  gangwayRail(ctx, s, -3);
  gangwayRail(ctx, s, 1);
  // Mooring chains reach the pier head's posts.
  for (const z of [-4, 2])
    for (let x = side + 1; x >= side - 4; x -= 1)
      if (empty(ctx, x, -2, z) && !inHull(x + 0.5, -1.5, z + 0.5))
        ctx.set(x, -2, z, mat.axis("iron_chain", "x"));
  for (const z of [-3, 1]) {
    for (let y = 0; y <= 2; y += 1) ctx.set(-5, y, z, mat.axis(s.beam, "y"));
    s.stand(-5, 3, z);
  }
}

/** A stringer stepping down beside the gangway, railed down to two bollards. */
function gangwayRail(ctx: BuildContext, s: Style, z: number): void {
  const { mat } = ctx;
  const bollard = [
    mat.axis(s.frame, "y"),
    mat.axis(s.frame, "y"),
    "waxed_oxidized_cut_copper_slab",
  ] as const;
  for (const [x, y, rail] of [
    [-6, -1, ["spruce_fence"]],
    [-7, -1, ["spruce_fence"]],
    [-8, -2, ["spruce_fence", "spruce_fence"]],
    [-9, -3, [mat.axis(s.frame, "y"), "spruce_fence"]],
    [-10, -3, bollard],
  ] as const) {
    ctx.set(x, y, z, mat.axis(s.beam, "x"));
    for (const [i, block] of rail.entries()) ctx.set(x, y + 1 + i, z, block);
  }
}

/** One chain from the first free cell above the rail up to the envelope. */
function shroud(ctx: BuildContext, chain: string, x: number, z: number): void {
  // Aft, the rail is the quarterdeck's, over the cabin's roof.
  let y = z <= CABIN.to ? 5 : 0;
  while (!empty(ctx, x, y, z) && y < 8) y += 1;
  for (; y < ENV.y && empty(ctx, x, y, z); y += 1)
    ctx.set(x, y, z, ctx.mat.axis(chain, "y"));
}

/** Shrouds from the rail to the envelope, and a cage of spars between. */
export function rigging(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const chain = s.copper.chain;
  for (const z of [-15, -12, -9, 2, 5, 8, 11, 14]) {
    const rail = z <= CABIN.to ? 5.5 : 0.5;
    const x = Math.max(2, Math.floor(breadth(rail, z + 0.5) - 0.3));
    shroud(ctx, chain, -x, z);
    shroud(ctx, chain, x, z);
  }
  // Mast: carries the lift, and the ladder into the envelope.
  for (let y = 0; y <= ENV.y - 4; y += 1)
    ctx.set(0, y, -2, mat.axis(s.dark, "y"));
  for (let y = 0; y <= ENV.y - 6; y += 1)
    ctx.set(0, y, -1, mat.block("ladder", { facing: "south" }));
  // The hatch in the belly is two long, so a climber's back clears the cloth.
  for (let y = ENV.y - 9; y <= ENV.y - 6; y += 1)
    if (!empty(ctx, 0, y, 0)) ctx.set(0, y, 0, ctx.AIR);
  for (let x = -5; x <= 5; x += 1)
    if (x !== 0) ctx.set(x, 6, -2, mat.axis(s.beam, "x"));
  for (const x of [-4, 4]) {
    ctx.set(x, 5, -2, mat.axis(chain, "y"));
    s.hang(x, 4, -2);
  }
}
