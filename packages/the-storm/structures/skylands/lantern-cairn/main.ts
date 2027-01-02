/**
 * A lit marker beside a route. Mount `plot`, box x and z -3 to 3, y -3 to 8.
 * Its lantern burns at the height a traveller looks for it.
 *
 * Five shapes, dealt to seeds 1 to 5: a crook, a trilithon, a holed standing
 * stone, a heaped cairn and a stone lantern.
 */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  cutCopper,
  footings,
  hideLights,
  lantern,
  porthole,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

const PATINA = cutCopper("waxed_oxidized");
const CHAIN = "waxed_oxidized_copper_chain";

const fieldstone = (ctx: BuildContext): Material =>
  ctx.mat.noise(
    [
      ["stone_bricks", 3],
      ["andesite", 3],
      ["cobblestone", 3],
      ["mossy_cobblestone", 1],
    ],
    { scale: 1.5 },
  );

/** Stones heaped by every passer-by, with a lamp in a niche and one on top. */
function heap(ctx: BuildContext): void {
  const stone = fieldstone(ctx);
  for (const [x, y, z] of cellsIn([-3, 0, -3, 3, 6, 2])) {
    const lump = (ctx.noise(x * 3 + y * 5, z * 3, { scale: 2 }) - 0.5) * 1.1;
    const reach = y < 2 ? 2.9 - y * 0.35 : 2.1 - Math.max(0, y - 4) * 0.6;
    if (Math.hypot(x, z + 0.4) < reach + lump) ctx.set(x, y, z, stone);
  }
  ctx.fill({ x: -1, y: 2, z: -1, w: 3, h: 4, d: 2 }, stone);
  ctx.fill({ x: 0, y: 2, z: -2, w: 1, h: 2, d: 3 }, ctx.AIR);
  ctx.set(0, 1, 0, stone);
  lantern(ctx, [0, 2, 0], false);
  ctx.set(0, 3, 0, ctx.AIR);
  ctx.fill({ x: 0, y: 2, z: 1, w: 1, h: 2, d: 2 }, ctx.AIR);
  ctx.set(0, 6, 0, ctx.mat.block("stone_brick_wall"));
  lantern(ctx, [0, 7, 0], false);
  // Offerings: a few more stones, and flowers someone keeps fresh.
  ctx.set(2, 0, 2, stone);
  ctx.set(-2, 0, 2, "stone_brick_slab[type=bottom]");
  ctx.set(2, 1, 2, "potted_blue_orchid");
  ctx.set(-2, 0, -3, "cobblestone_slab[type=bottom]");
}

/** A bent ship's timber that holds its lantern out like a shepherd's crook. */
function crook(ctx: BuildContext): void {
  const { mat } = ctx;
  const timber = "dark_oak_log";
  beam(ctx, [2, 0, 0], [3, 5, 0], timber);
  beam(ctx, [3, 6, 0], [2, 8, 0], timber);
  beam(ctx, [1, 8, 0], [-1, 8, 0], timber);
  ctx.set(-2, 8, 0, mat.stairs("dark_oak_stairs", { ascend: "right" }));
  ctx.set(-2, 7, 0, mat.stairs("dark_oak_stairs", { ascend: "right" }));
  ctx.fill({ x: 0, y: 6, z: 0, w: 1, h: 2, d: 1 }, mat.axis(CHAIN, "y"));
  lantern(ctx, [0, 5, 0], true);
  lantern(ctx, [-1, 7, 0], true);
  // Wedged upright with stones, and a knee to stop it twisting.
  const stone = fieldstone(ctx);
  for (const [x, y, z] of cellsIn([0, 0, -2, 3, 1, 2])) {
    const near = Math.hypot(x - 2, z) + y * 1.1;
    if (near < 1.9 && ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, stone);
  }
  ctx.set(0, 0, 0, mat.stairs("stone_brick_stairs", { ascend: "right" }));
  ctx.set(1, 1, 0, mat.stairs("dark_oak_stairs", { ascend: "right" }));
}

/** Two stones and a lintel, roofed with copper. */
function trilithon(ctx: BuildContext): void {
  const { mat } = ctx;
  const stone = fieldstone(ctx);
  for (const side of [-1, 1]) {
    const ascend = side < 0 ? "right" : "left";
    ctx.fill({ x: side * 2, y: 0, z: -1, w: 1, h: 1, d: 3 }, stone);
    ctx.fill({ x: side * 2, y: 1, z: 0, w: 1, h: 3, d: 1 }, stone);
    ctx.set(
      side * 2,
      1,
      -1,
      mat.stairs("stone_brick_stairs", { ascend: "front" }),
    );
    ctx.set(
      side * 2,
      1,
      1,
      mat.stairs("stone_brick_stairs", { ascend: "back" }),
    );
    ctx.set(side * 3, 0, 0, mat.stairs("stone_brick_stairs", { ascend }));
    ctx.set(side * 3, 4, 0, mat.stairs(PATINA_STAIRS, { ascend, half: "top" }));
    ctx.set(
      side,
      3,
      0,
      mat.stairs("stone_brick_stairs", {
        ascend: side < 0 ? "left" : "right",
        half: "top",
      }),
    );
  }
  ctx.fill({ x: -2, y: 4, z: 0, w: 5, h: 1, d: 1 }, "stone_bricks");
  ctx.fill(
    { x: -1, y: 0, z: 0, w: 3, h: 1, d: 1 },
    "smooth_stone_slab[type=bottom]",
  );
  ctx.set(0, 3, 0, mat.axis(CHAIN, "y"));
  lantern(ctx, [0, 2, 0], true);
  ctx.fill(
    { x: -1, y: 5, z: 0, w: 3, h: 1, d: 1 },
    "waxed_oxidized_cut_copper",
  );
  lantern(ctx, [0, 6, 0], false);
  for (const side of [-1, 1])
    ctx.set(
      side * 2,
      5,
      0,
      mat.stairs(PATINA_STAIRS, { ascend: side < 0 ? "right" : "left" }),
    );
}

const PATINA_STAIRS = "waxed_oxidized_cut_copper_stairs";

/** A garden lantern grown to the height of a house. */
function stoneLantern(ctx: BuildContext): void {
  const stone = fieldstone(ctx);
  const { mat } = ctx;
  ctx.fill({ x: -1, y: 0, z: -1, w: 3, h: 1, d: 3 }, stone);
  for (const [dx, dz, ascend] of [
    [-2, 0, "right"],
    [2, 0, "left"],
    [0, -2, "front"],
    [0, 2, "back"],
  ] as const)
    ctx.set(dx, 0, dz, mat.stairs("stone_brick_stairs", { ascend }));
  ctx.fill({ x: 0, y: 1, z: 0, w: 1, h: 2, d: 1 }, "chiseled_stone_bricks");
  // Firebox: a porthole before and behind, calcite cheeks.
  for (const [x, , z] of cellsIn([-1, 2, -1, 1, 2, 1]))
    if (x !== 0 || z !== 0) ctx.set(x, 2, z, "stone_brick_slab[type=top]");
  ctx.fill({ x: -1, y: 3, z: -1, w: 3, h: 3, d: 3 }, "calcite");
  for (const z of [-1, 1]) porthole(ctx, [0, 4, z], "z");
  ctx.fill({ x: 0, y: 3, z: 0, w: 1, h: 2, d: 1 }, ctx.AIR);
  lantern(ctx, [0, 3, 0], false);
  fitSolid(ctx, {
    bounds: [-3, 6, -3, 3, 7, 3],
    inside: (x, y, z) =>
      Math.max(Math.abs(x - 0.5), Math.abs(z - 0.5)) < 2.6 - (y - 6) * 1.1 &&
      y >= 6,
    kit: PATINA,
  });
  ctx.set(0, 8, 0, mat.block("waxed_lightning_rod", { facing: "up" }));
}

/** An old standing stone with a hole worn through it, fitted with glass. */
function holedStone(ctx: BuildContext): void {
  const stone = ctx.mat.noise(
    [
      ["calcite", 4],
      ["diorite", 2],
      ["andesite", 1],
    ],
    { scale: 2 },
  );
  for (const [x, y, z] of cellsIn([-3, 0, -1, 3, 8, 1])) {
    const lean = y * 0.16 - 0.5;
    const half = 2.5 - Math.max(0, y - 4) ** 1.6 * 0.24;
    // A foot all round, and a buttress that tapers up the back.
    const buttress = z < 1 && y < 5 && Math.abs(x - lean) < 2.9 - y * 0.4;
    if ((buttress || z === 0 || y < 1) && Math.abs(x - lean) <= half)
      ctx.set(x, y, z, stone);
  }
  ctx.fill({ x: 0, y: 3, z: -1, w: 1, h: 1, d: 3 }, ctx.AIR);
  porthole(ctx, [0, 3, 0], "z");
  ctx.set(0, 1, 1, "stone_bricks");
  lantern(ctx, [0, 2, 1], false);
  ctx.set(2, 0, 2, "stone_brick_slab[type=bottom]");
  ctx.set(-3, 0, 1, "cobblestone_slab[type=bottom]");
}

const cairn = ((ctx) => {
  variant(ctx, [crook, trilithon, holedStone, heap, stoneLantern])(ctx);
  footings(ctx, [-3, 0, -3, 3, 0, 3], fieldstone(ctx));
  hideLights(ctx, [-3, 0, -3, 3, 9, 3]);
}) satisfies BuildProgram;

export default cairn;
