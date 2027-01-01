/** Inside the harbour hall: doors, stair, office, loft, trusses and hearth. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { copperDoor } from "./kit.ts";
import type { Style } from "./style.ts";

export function interior(ctx: BuildContext, s: Style): void {
  doorway(ctx, s);
  loftStair(ctx);
  office(ctx);
  mess(ctx);
  hallCeiling(ctx, s);
  loft(ctx, s);
  trusses(ctx, s);
}

/** Front door, double and recessed. */
function doorway(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  ctx.clear({ x: -14, y: 2, z: -16, w: 3, h: 3, d: 2 });
  copperDoor(ctx, [-14, 2, -16], "north", "left");
  copperDoor(ctx, [-12, 2, -16], "north", "right");
  for (const [x, ascend] of [
    [-14, "left"],
    [-13, "back"],
    [-12, "right"],
  ] as const) {
    ctx.set(x, 4, -16, mat.axis(s.beam, "x"));
    ctx.set(x, 4, -15, mat.stairs("spruce_stairs", { ascend, half: "top" }));
  }
}

/** Stair to the loft along the back wall, with stores under it. */
function loftStair(ctx: BuildContext): void {
  const { mat } = ctx;
  for (let i = 0; i < 6; i += 1) {
    const x = -17 + i;
    ctx.set(x, 2 + i, -23, mat.stairs("spruce_stairs", { ascend: "right" }));
    for (let y = 2; y < 2 + i; y += 1)
      ctx.set(
        x,
        y,
        -23,
        y === 1 + i ? "spruce_planks" : "barrel[facing=south]",
      );
    if (i < 5) ctx.clear({ x, y: 7, z: -23, w: 1, h: 1, d: 1 });
  }
  for (let x = -17; x <= -13; x += 1) ctx.set(x, 8, -22, "spruce_fence");
  ctx.set(-18, 8, -23, "spruce_fence");
  ctx.set(-18, 8, -22, "spruce_fence");
}

/** Harbour master's counter, ledgers and charts. */
function office(ctx: BuildContext): void {
  const { mat } = ctx;
  for (let x = -18; x <= -15; x += 1)
    ctx.set(
      x,
      2,
      -19,
      mat.stairs("dark_oak_stairs", { ascend: "back", half: "top" }),
    );
  ctx.set(-16, 3, -19, "candle[candles=2,lit=true]");
  ctx.set(-18, 3, -19, mat.block("lectern", { facing: "south" }));
  ctx.set(-18, 2, -21, "cartography_table");
  ctx.set(-9, 2, -23, mat.block("chiseled_bookshelf", { facing: "south" }));
  ctx.set(-8, 2, -23, "bookshelf");
  ctx.set(-8, 3, -23, "bookshelf");
  ctx.set(-10, 2, -23, "barrel[facing=up]");
  for (const x of [-10, -9, -8])
    ctx.set(x, 2, -17, mat.stairs("spruce_stairs", { ascend: "front" }));
}

/** A mess table under the east lantern, and crews' kit by the tower door. */
function mess(ctx: BuildContext): void {
  const { mat } = ctx;
  for (let z = -22; z <= -20; z += 1) {
    ctx.set(
      -9,
      2,
      z,
      mat.stairs("dark_oak_stairs", { ascend: "right", half: "top" }),
    );
    ctx.set(-10, 2, z, mat.stairs("spruce_stairs", { ascend: "left" }));
  }
  ctx.set(-9, 3, -21, "candle[candles=2,lit=true]");
  ctx.set(-9, 3, -20, "decorated_pot");
  ctx.set(-15, 2, -17, "barrel[facing=up]");
  ctx.set(-16, 2, -17, mat.block("chest", { facing: "north" }));
  ctx.set(-15, 3, -17, "potted_fern");
  for (const [x, y, z] of cellsIn([-14, 2, -21, -12, 2, -18]))
    ctx.set(x, y, z, x === -13 ? "white_carpet" : "orange_carpet");
}

function hallCeiling(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const x of [-16, -10]) {
    ctx.set(x, 6, -20, mat.axis("iron_chain", "y"));
    s.hang(x, 5, -20);
  }
  for (let z = -24; z <= -16; z += 1)
    for (const x of [-16, -10]) ctx.set(x, 7, z, mat.axis(s.beam, "z"));
  // The beams stop short of the stairwell.
  ctx.clear({ x: -17, y: 7, z: -23, w: 5, h: 1, d: 1 });
}

/** Loft: bunks, chart table and a reading bay behind the oriel. */
function loft(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const [x, z] of [
    [-18, -18],
    [-18, -16],
  ] as const) {
    ctx.set(x, 8, z, mat.block("cyan_bed", { part: "head", facing: "west" }));
    ctx.set(
      x + 1,
      8,
      z,
      mat.block("cyan_bed", { part: "foot", facing: "west" }),
    );
  }
  ctx.set(-18, 8, -17, "barrel[facing=up]");
  s.stand(-18, 9, -17);
  for (const x of [-14, -13, -12])
    ctx.set(
      x,
      8,
      -19,
      mat.stairs("dark_oak_stairs", { ascend: "back", half: "top" }),
    );
  ctx.set(-13, 9, -19, "cartography_table");
  ctx.set(-12, 9, -19, "candle[candles=3,lit=true]");
  for (const x of [-15, -14, -12, -11])
    ctx.set(x, 8, -14, mat.stairs("spruce_stairs", { ascend: "front" }));
  for (const x of [-9, -8]) ctx.set(x, 8, -24, "bookshelf");
  ctx.set(-8, 8, -23, mat.block("chest", { facing: "west" }));
}

/** Trusses across the open roof. */
function trusses(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const x of [-17, -9]) {
    for (let z = -25; z <= -15; z += 1)
      ctx.set(x, 12, z, mat.axis(s.beam, "z"));
    for (let y = 13; y <= 18; y += 1) ctx.set(x, y, -20, mat.axis(s.beam, "y"));
    ctx.set(x, 11, -20, mat.axis("iron_chain", "y"));
    s.hang(x, 10, -20);
  }
}

/** Whether a cell is part of the stack, which narrows as it climbs. */
function inStack(x: number, y: number, z: number): boolean {
  if (z === -24 && y > 16) return false;
  return y <= 6 || x !== -22 || z === -23;
}

export function chimney(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([-22, -4, -24, -21, 20, -22]))
    if (inStack(x, y, z)) ctx.set(x, y, z, y > 17 ? "tuff_bricks" : s.stone);
  ctx.set(-22, 7, -24, mat.stairs(s.stoneStairs, { ascend: "right" }));
  ctx.set(-22, 7, -22, mat.stairs(s.stoneStairs, { ascend: "right" }));
  for (const z of [-23, -22]) {
    ctx.set(-21, 21, z, "tuff_brick_wall");
    ctx.set(-22, 21, z, z === -23 ? "tuff_brick_wall" : ctx.KEEP);
  }
  // Hearth in the hall.
  ctx.set(-18, 2, -23, ctx.KEEP);
  ctx.set(-19, 2, -23, "campfire[lit=true]");
  ctx.set(-19, 3, -23, ctx.AIR);
  ctx.set(-19, 4, -23, mat.axis(s.beam, "z"));
}
