/** A beekeeper's turf burrow: a round door, hives in the back wall, a tree on top. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { apiary, honeyDen } from "./burrow-bees.ts";
import { door, path, plants, roundel, turf } from "./yard.ts";

const FRONT = 1;
/** The middle of the round door. */
const DOOR = -2;

/** Distance from a cell to the den's floor plan; zero inside it. */
function fromDen(x: number, z: number): number {
  return Math.hypot(Math.max(-3 - x, x - 2, 0), Math.max(-4 - z, z, 0));
}

/** Height of the mound: full over the den, then falling away on every side. */
function mound(ctx: BuildContext, x: number, z: number): number {
  const d = fromDen(x, z);
  const crown = Math.hypot(x + 0.5, z + 2) < 2.4 ? 1 : 0;
  return (
    5 +
    crown -
    Math.max(0, d - 0.9) * 1.9 +
    (ctx.noise(x, z, { scale: 3 }) - 0.5) * 0.9
  );
}

export function burrow(ctx: BuildContext): void {
  turf(ctx);
  const rubble = ctx.mat.noise(
    [
      ["cobblestone", 4],
      ["mossy_cobblestone", 3],
      ["andesite", 2],
      ["stone_bricks", 2],
    ],
    { scale: 2 },
  );
  hill(ctx, rubble);
  hollow(ctx);
  facade(ctx, rubble);
  chimney(ctx, rubble);
  tree(ctx);
  honeyDen(ctx);
  apiary(ctx);
  path(ctx, [
    [-2, 2],
    [-2, 3],
    [-2, 4],
    [-1, 4],
    [-1, 5],
    [0, 5],
    [0, 6],
    [-3, 3],
  ]);
  plants(ctx, [
    [-5, 3, "fern"],
    [-5, 4, "allium"],
    [-4, 5, "cornflower"],
    [-3, 5, "oxeye_daisy"],
    [-4, 4, "dandelion"],
    [0, 3, "oxeye_daisy"],
    [1, 6, "cornflower"],
    [2, 6, "allium"],
    [3, 6, "dandelion"],
    [5, 2, "short_grass"],
    [6, 1, "allium"],
  ]);
}

/** The turf mound, with the den's rubble lining and log ceiling under it. */
function hill(ctx: BuildContext, rubble: Material): void {
  const ceiling = ctx.mat.axis("oak_log", "x");
  for (const [x, , z] of cellsIn([-6, 0, -6, 6, 0, FRONT])) {
    if (Math.hypot(x, z) >= 7.6) continue;
    const top = Math.round(mound(ctx, x, z));
    // Moss, not turf: a grass block's side is bare dirt and stripes the slope.
    for (let y = 0; y < top; y += 1) ctx.set(x, y, z, "moss_block");
    const d = fromDen(x, z);
    if (d > 1) continue;
    for (let y = -3; y <= 2; y += 1) ctx.set(x, y, z, rubble);
    ctx.set(x, 3, z, d === 0 ? ceiling : "moss_block");
    ctx.set(x, 4, z, "moss_block");
  }
  shag(ctx);
}

/** Overgrowth that breaks the steps of the slope: bushes, tufts and flowers. */
function shag(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-6, 0, -6, 6, 6, FRONT])) {
    if (ctx.get(x, y, z) !== ctx.KEEP || Math.hypot(x, z) >= 7.6) continue;
    if (ctx.get(x, y - 1, z) !== "minecraft:moss_block") continue;
    const pick = ctx.noise(x * 5 + y, z * 5 - y, { scale: 2, salt: 9 });
    const growth = SHAG.find(([below]) => pick < below)?.[1];
    if (growth !== undefined) ctx.set(x, y, z, growth);
  }
}

const SHAG: readonly (readonly [below: number, block: string])[] = [
  [0.3, "azalea_leaves[persistent=true]"],
  [0.36, "flowering_azalea_leaves[persistent=true]"],
  [0.48, "moss_carpet"],
  [0.56, "short_grass"],
  [0.6, "dandelion"],
  [0.64, "allium"],
  [0.72, "moss_carpet"],
];

/** The den's room and floor. */
function hollow(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-3, 0, -4, 2, 2, 0]))
    ctx.set(x, y, z, ctx.AIR);
  for (const [x, y, z] of cellsIn([-3, -1, -4, 2, -1, 0]))
    ctx.set(x, y, z, (x + z + 20) % 4 === 0 ? "packed_mud" : "oak_planks");
}

function facade(ctx: BuildContext, rubble: Material): void {
  // Rubble front, one proud of the turf, rising to an arched crown.
  for (let x = -5; x <= 4; x += 1) {
    const crown = Math.round(4.9 - ((x + 0.5) / 2.6) ** 2 * 0.95);
    for (let y = -3; y <= crown; y += 1) ctx.set(x, y, FRONT + 1, rubble);
    ctx.set(
      x,
      crown,
      FRONT + 1,
      Math.abs(x + 0.5) < 3 ? "cobblestone_slab[type=bottom]" : rubble,
    );
  }
  doorway(ctx);
  // The den is lit through the Skywrights' round copper window.
  roundel(ctx, { axis: "z", plane: FRONT + 1, at: 2, y: 1 });
  ctx.set(2, 1, FRONT, ctx.AIR);
}

/** Round doorway: an oak ring with the door inside it. */
function doorway(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [dx, y] of cellsIn([-2, -1, 0, 2, 3, 0])) {
    const d = Math.hypot(dx, y - 1);
    if (d > 2.5) continue;
    if (d > 1.5) {
      const axis = Math.abs(dx) === 2 ? "y" : "x";
      ctx.set(DOOR + dx, y, FRONT + 1, mat.axis("stripped_oak_log", axis));
    } else if (y >= 0) {
      ctx.set(DOOR + dx, y, FRONT + 1, ctx.AIR);
      ctx.set(DOOR + dx, y, FRONT, "spruce_planks");
    }
  }
  door(ctx, [DOOR, FRONT], "right");
  ctx.set(DOOR, 2, FRONT, "honeycomb_block");
  for (const x of [DOOR - 1, DOOR + 1]) ctx.set(x, 1, FRONT, "glass_pane");
}

/**
 * A broad stack on the shoulder of the mound. The hearth below it is cold: one
 * can step in beside the ashes, where rungs run up the side of the flue to a
 * ledge. The beekeeper hides the good honey there.
 */
function chimney(ctx: BuildContext, rubble: Material): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([-1, 3, -6, 2, 6, -4]))
    ctx.set(x, y, z, rubble);
  for (const x of [0, 1])
    ctx.fill({ x, y: 0, z: -6, w: 1, h: 3, d: 1 }, rubble);
  // The flue is two wide: rungs on one side, room for the climber on the other.
  ctx.fill({ x: 0, y: 0, z: -5, w: 2, h: 7, d: 1 }, ctx.AIR);
  ctx.fill(
    { x: 0, y: 0, z: -5, w: 1, h: 5, d: 1 },
    mat.block("ladder", { facing: "east" }),
  );
  ctx.fill({ x: 0, y: 4, z: -4, w: 1, h: 2, d: 1 }, ctx.AIR);
  ctx.set(1, 4, -4, mat.block("chest", { facing: "west" }));
  ctx.set(1, 5, -4, mat.block("cobblestone_slab", { type: "top" }));
  // A cap on four posts keeps the rain out of it.
  for (const [x, , z] of cellsIn([-1, 8, -6, 2, 8, -4])) {
    if (x !== 0 && x !== 1 && z !== -5) ctx.set(x, 7, z, "cobblestone_wall");
    ctx.set(x, 8, z, "cobblestone_slab[type=bottom]");
  }
}

/** A small wind-bent oak rooted in the roof. */
function tree(ctx: BuildContext): void {
  const { mat } = ctx;
  const trunk = [
    [-3, 4, -3],
    [-3, 5, -3],
    [-3, 6, -3],
    [-4, 6, -3],
    [-4, 7, -3],
    [-4, 8, -3],
    [-4, 8, -2],
  ] as const;
  for (const [x, y, z] of trunk) ctx.set(x, y, z, mat.axis("oak_wood", "y"));
  ctx.set(
    -4,
    7,
    -2,
    mat.block("bee_nest", { facing: "south", honey_level: "5" }),
  );
  leaves(ctx, [-4, 9, -2], 2.5);
  leaves(ctx, [-3, 10, -4], 1.9);
}

/** A ragged, flattened ball of leaves. */
function leaves(
  ctx: BuildContext,
  [cx, cy, cz]: readonly [x: number, y: number, z: number],
  radius: number,
): void {
  for (const [x, y, z] of cellsIn([-6, 7, -6, 1, 12, 2])) {
    const d = Math.hypot(x - cx, (y - cy) * 1.35, z - cz);
    const ragged = ctx.noise(x * 3 + y, z * 3, { scale: 2 }) * 0.5;
    if (d < radius - ragged && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, "oak_leaves[persistent=true]");
  }
}
