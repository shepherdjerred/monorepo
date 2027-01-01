/** Hull, decks, cabin, rudder and rigging of the airship. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { copperDoor } from "./kit.ts";
import { drive } from "./drive.ts";
import { ENV } from "./envelope.ts";
import { empty, type Style } from "./style.ts";

const STERN = -19;
const BOW = 20;
const DEPTH = 7.5;
const CABIN = { from: -18, to: -8 };

/** Top of the bulwark: swept up fore and aft. */
function sheer(z: number): number {
  if (z < CABIN.to + 0.9) return 6;
  return 1 + 4 * Math.max(0, z / BOW) ** 2.2;
}

/** Half breadth of the hull at a height; negative outside it. */
function breadth(y: number, z: number): number {
  const top = sheer(z);
  if (y > top) return -1;
  // The stem rakes forward and the stern post aft as they rise.
  const rise = (y + DEPTH) / (top + DEPTH);
  if (rise <= 0) return -1;
  const bow = BOW - 7 * (1 - rise) ** 1.6;
  const stern = STERN + 4 * (1 - rise) ** 1.4;
  if (z > bow || z < stern) return -1;
  const mid = -2;
  const t = z > mid ? (z - mid) / (bow - mid) : (mid - z) / (mid - stern);
  const plan = z > mid ? 1 - t ** 2.5 : 1 - 0.42 * t ** 2.2;
  return 5.6 * plan * rise ** 0.42;
}

/** Cabin sides and transom: posts, glass, and a sill of calcite. */
function cabinSide(s: Style, x: number, y: number, z: number): Kit {
  const transom = z <= STERN + 1;
  const post = transom ? x % 2 === 0 && x !== 0 : (z - CABIN.to) % 3 === 0;
  if (post) return { full: "spruce_log[axis=y]" };
  return y === 3 && !transom ? { full: "calcite" } : { full: s.glass };
}

const inHull = (x: number, y: number, z: number): boolean =>
  Math.abs(x - 0.5) < breadth(y, z);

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

/** An empty cell inside the hull. */
const hollow = (ctx: BuildContext, x: number, y: number, z: number): boolean =>
  inHull(x + 0.5, y + 0.5, z + 0.5) && empty(ctx, x, y, z);

const CREAM: Kit = { full: "smooth_quartz" };
const TEAL: Kit = { full: "waxed_oxidized_cut_copper" };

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
  if (y < -5) return s.oak;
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
  decks(ctx, s);
  cabin(ctx, s);
  hold(ctx, s);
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

/** The foremost cell of the hull on the centre line at a height, if any. */
function stemAt(y: number): number | null {
  for (let z = BOW + 2; z >= 10; z -= 1)
    if (inHull(0.5, y + 0.5, z + 0.5)) return z;
  return null;
}

/** Keel, stem and a raking bowsprit with a copper prow. */
function keel(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (let z = -15; z <= 13; z += 1) ctx.set(0, -8, z, mat.axis(s.dark, "z"));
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

/** Captain's cabin under the quarterdeck, glazed across the stern. */
function cabin(ctx: BuildContext, s: Style): void {
  quarterdeck(ctx);
  bulkhead(ctx, s);
  // Helm.
  ctx.set(0, 5, -11, ctx.mat.axis(s.dark, "y"));
  ctx.set(
    0,
    6,
    -11,
    ctx.mat.block("grindstone", { face: "floor", facing: "south" }),
  );
  s.stand(2, 5, -9);
  cabinFittings(ctx, s);
}

/** The cabin's roof deck, and the room under it cleared of hull. */
function quarterdeck(ctx: BuildContext): void {
  for (const [x, , z] of cellsIn([-6, 0, STERN, 6, 0, CABIN.to])) {
    if (!inHull(x + 0.5, 4.5, z + 0.5)) continue;
    // The hull closes itself off at the break of the deck; open it up again.
    const room = z > STERN + 1 && Math.abs(x) < breadth(1.5, z + 0.5) - 1.3;
    if (room) for (let y = 0; y <= 5; y += 1) ctx.set(x, y, z, ctx.AIR);
    if (room || empty(ctx, x, 4, z)) ctx.set(x, 4, z, "spruce_planks");
  }
}

/** Forward bulkhead, with the door in the middle and ladders either side. */
function bulkhead(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const panel = (x: number, y: number): string => {
    if (y === 5) return "spruce_fence";
    if (y === 4) return mat.axis(s.frame, "x");
    if (Math.abs(x) % 2 === 1) return mat.axis(s.frame, "y");
    return y === 0 || y === 3 ? "calcite" : s.glass;
  };
  for (const [x, y, z] of cellsIn([-5, 0, CABIN.to, 5, 5, CABIN.to]))
    ctx.set(x, y, z, panel(x, y));
  copperDoor(ctx, [0, 0, CABIN.to], "north");
  ctx.set(0, 2, CABIN.to, "calcite");
  for (const x of [-3, 3]) {
    for (let y = 0; y <= 4; y += 1)
      ctx.set(x, y, CABIN.to + 1, mat.block("ladder", { facing: "south" }));
    ctx.set(x, 5, CABIN.to, ctx.AIR);
  }
}

/** Inside: bed, desk, charts, a stove of lanterns. */
function cabinFittings(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  ctx.set(
    -3,
    0,
    -16,
    mat.block("orange_bed", { part: "head", facing: "north" }),
  );
  ctx.set(
    -3,
    0,
    -15,
    mat.block("orange_bed", { part: "foot", facing: "north" }),
  );
  for (const x of [-1, 0, 1])
    ctx.set(
      x,
      0,
      -14,
      mat.stairs("dark_oak_stairs", { ascend: "front", half: "top" }),
    );
  ctx.set(0, 0, -15, mat.stairs("spruce_stairs", { ascend: "back" }));
  ctx.set(1, 1, -14, "candle[candles=3,lit=true]");
  ctx.set(3, 0, -12, "cartography_table");
  ctx.set(3, 0, -13, mat.block("chest", { facing: "west" }));
  ctx.set(-3, 0, -11, "bookshelf");
  ctx.set(-3, 1, -11, "bookshelf");
  s.hang(0, 3, -12);
}

function hold(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const z of [-10, -3, 8]) s.hang(0, -2, z);
  for (const [x, y, z, state] of [
    [2, -4, -8, "barrel[facing=up]"],
    [3, -4, -8, "barrel[facing=up]"],
    [3, -3, -8, "barrel[facing=up]"],
    [-3, -4, -7, "barrel[facing=south]"],
    [-3, -4, -6, "barrel[facing=up]"],
    [3, -4, -2, "hay_block"],
    [3, -4, -1, "hay_block"],
    [-3, -4, -1, "chest[facing=east]"],
    [-3, -4, 1, "barrel[facing=east]"],
    [2, -4, 9, "barrel[facing=up]"],
  ] as const)
    if (inHull(x + 0.5, y + 0.5, z + 0.5)) ctx.set(x, y, z, mat.block(state));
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
  // Mooring chains reach the pier head's posts.
  for (const z of [-4, 2])
    for (let x = side + 1; x >= side - 4; x -= 1)
      if (empty(ctx, x, -2, z)) ctx.set(x, -2, z, mat.axis("iron_chain", "x"));
  for (const z of [-3, 1]) {
    for (let y = 0; y <= 2; y += 1) ctx.set(-5, y, z, mat.axis(s.beam, "y"));
    s.stand(-5, 3, z);
  }
}

/** One chain from the first free cell above the rail up to the envelope. */
function shroud(ctx: BuildContext, chain: string, x: number, z: number): void {
  let y = 0;
  while (!empty(ctx, x, y, z) && y < 8) y += 1;
  for (; y < ENV.y && empty(ctx, x, y, z); y += 1)
    ctx.set(x, y, z, ctx.mat.axis(chain, "y"));
}

/** Shrouds from the rail to the envelope, and a cage of spars between. */
export function rigging(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const chain = s.copper.chain;
  for (const z of [-15, -12, -9, 2, 5, 8, 11, 14]) {
    const x = Math.max(2, Math.floor(breadth(0.5, z + 0.5) - 0.3));
    shroud(ctx, chain, -x, z);
    shroud(ctx, chain, x, z);
  }
  // Mast: carries the lift, and the ladder into the envelope.
  for (let y = 0; y <= ENV.y - 4; y += 1)
    ctx.set(0, y, -2, mat.axis(s.dark, "y"));
  for (let y = 0; y <= ENV.y - 6; y += 1)
    ctx.set(0, y, -1, mat.block("ladder", { facing: "south" }));
  for (let x = -5; x <= 5; x += 1)
    if (x !== 0) ctx.set(x, 6, -2, mat.axis(s.beam, "x"));
  for (const x of [-4, 4]) {
    ctx.set(x, 5, -2, mat.axis(chain, "y"));
    s.hang(x, 4, -2);
  }
}
