/** The captain's cabin, and the quarterdeck over it. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { breadth, CABIN, inHull, STERN } from "./hull-shape.ts";
import { copperDoor } from "./kit.ts";
import { empty, type Style } from "./style.ts";

/** Cabin sides and transom: posts, glass, and a sill of calcite. */
export function cabinSide(s: Style, x: number, y: number, z: number): Kit {
  const transom = z <= STERN + 1;
  const post = transom ? x % 2 === 0 && x !== 0 : (z - CABIN.to) % 3 === 0;
  if (post) return { full: "spruce_log[axis=y]" };
  return y === 3 && !transom ? { full: "calcite" } : { full: s.glass };
}

/** Captain's cabin under the quarterdeck, glazed across the stern. */
export function cabin(ctx: BuildContext, s: Style): void {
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
  s.stand(1, 5, -11);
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
    // The cream strake is for the outside; indoors it gets a floor laid over.
    if (!empty(ctx, x + Math.sign(x), -1, z)) cabinFloor(ctx, x, z);
  }
}

/** A checkered floor marks the captain's room off from the decks. */
function cabinFloor(ctx: BuildContext, x: number, z: number): void {
  if (z <= STERN + 1) return;
  const dark = (x + z) % 2 === 0;
  ctx.set(x, -1, z, dark ? "dark_oak_planks" : "spruce_planks");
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
    for (const side of [x - 1, x + 1])
      ctx.set(side, 5, CABIN.to, mat.axis(s.frame, "y"));
  }
}

/** Inside: bed, desk, charts, a stove of lanterns. */
function cabinFittings(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  ctx.set(
    -2,
    0,
    -16,
    mat.block("orange_bed", { part: "head", facing: "north" }),
  );
  ctx.set(
    -2,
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
  ctx.set(3, 0, -10, mat.block("chest", { facing: "west" }));
  ctx.set(-3, 0, -11, "bookshelf");
  ctx.set(-3, 1, -11, "bookshelf");
  s.hang(0, 3, -12);
}
