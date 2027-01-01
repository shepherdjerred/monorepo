/** A turf burrow: a round door in a rubble front and a tree growing on top. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { garden, gallows, path, plants, turf, woodpile } from "./yard.ts";

const FRONT = 1;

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
  den(ctx);
  path(ctx, [
    [-1, 2],
    [-1, 3],
    [-1, 4],
    [0, 4],
    [0, 5],
    [0, 6],
    [-2, 3],
    [1, 5],
  ]);
  garden(ctx, { x: 2, z: 4, w: 3, d: 2 });
  woodpile(ctx, { x: -5, z: 2, rows: [2, 1], log: "oak_log" });
  gallows(ctx, -5, 5, 1);
  plants(ctx, [
    [4, 2, "fern"],
    [2, 2, "oxeye_daisy"],
    [5, 2, "short_grass"],
    [-3, 4, "dandelion"],
    [1, 3, "dandelion"],
    [-3, 5, "short_grass"],
    [3, 6, "dandelion"],
  ]);
}

/** The turf mound, with the den's rubble lining and log ceiling under it. */
function hill(ctx: BuildContext, rubble: Material): void {
  const green = ctx.mat.noise(
    [
      ["grass_block", 6],
      ["moss_block", 4],
    ],
    { scale: 3 },
  );
  const ceiling = ctx.mat.axis("oak_log", "x");
  for (const [x, , z] of cellsIn([-6, 0, -6, 6, 0, FRONT])) {
    if (Math.hypot(x, z) >= 7.6) continue;
    const top = Math.round(mound(ctx, x, z));
    for (let y = 0; y < top; y += 1)
      ctx.set(x, y, z, y === top - 1 ? green : "moss_block");
    const d = fromDen(x, z);
    if (d > 1) continue;
    for (let y = -3; y <= 2; y += 1) ctx.set(x, y, z, rubble);
    ctx.set(x, 3, z, d === 0 ? ceiling : "moss_block");
    ctx.set(x, 4, z, green);
  }
}

/** The den's room and floor. */
function hollow(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-3, 0, -4, 2, 2, 0]))
    ctx.set(x, y, z, ctx.AIR);
  for (const [x, y, z] of cellsIn([-3, -1, -4, 2, -1, 0]))
    ctx.set(x, y, z, (x + z + 20) % 4 === 0 ? "packed_mud" : "oak_planks");
}

function den(ctx: BuildContext): void {
  const { mat } = ctx;
  ctx.set(-3, 0, -4, mat.block("red_bed", { part: "head", facing: "west" }));
  ctx.set(-2, 0, -4, mat.block("red_bed", { part: "foot", facing: "west" }));
  ctx.set(0, 0, -5, "campfire[lit=true]");
  ctx.set(
    0,
    1,
    -5,
    mat.stairs("cobblestone_stairs", { ascend: "back", half: "top" }),
  );
  ctx.set(2, 0, -4, mat.block("chest", { facing: "west" }));
  ctx.set(2, 0, -3, "barrel[facing=up]");
  ctx.set(2, 1, -3, "potted_red_mushroom");
  ctx.set(2, 0, 0, "crafting_table");
  ctx.set(-3, 0, -2, mat.stairs("oak_stairs", { ascend: "left", half: "top" }));
  ctx.set(-3, 1, -2, "candle[candles=3,lit=true]");
  ctx.set(-3, 0, -1, mat.stairs("oak_stairs", { ascend: "back" }));
  ctx.set(0, 2, -2, "lantern[hanging=true]");
  ctx.set(-3, 0, 0, "bookshelf");
  ctx.set(-3, 1, 0, "bookshelf");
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
  gardenWindow(ctx);
}

/** Round doorway: an oak ring with the door inside it. */
function doorway(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [dx, y] of cellsIn([-2, -1, 0, 2, 3, 0])) {
    const d = Math.hypot(dx, y - 1);
    if (d > 2.5) continue;
    if (d > 1.5) {
      const axis = Math.abs(dx) === 2 ? "y" : "x";
      ctx.set(-1 + dx, y, FRONT + 1, mat.axis("stripped_oak_log", axis));
    } else if (y >= 0) {
      ctx.set(-1 + dx, y, FRONT + 1, ctx.AIR);
      ctx.set(-1 + dx, y, FRONT, "spruce_planks");
    }
  }
  for (const [y, half] of [
    [0, "lower"],
    [1, "upper"],
  ] as const)
    ctx.set(
      -1,
      y,
      FRONT,
      mat.block("spruce_door", { facing: "north", half, hinge: "right" }),
    );
  ctx.set(-1, 2, FRONT, "waxed_cut_copper");
  for (const x of [-2, 0]) ctx.set(x, 1, FRONT, "glass_pane");
}

/** Round window over the garden. */
function gardenWindow(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const y of [1, 2]) {
    ctx.set(2, y, FRONT + 1, "glass_pane");
    ctx.set(2, y, FRONT, ctx.AIR);
  }
  ctx.set(
    2,
    0,
    FRONT + 2,
    mat.stairs("oak_stairs", { ascend: "back", half: "top" }),
  );
  ctx.set(2, 1, FRONT + 2, "potted_dandelion");
  ctx.set(
    1,
    2,
    FRONT + 2,
    mat.block("oak_trapdoor", { facing: "south", open: "true", half: "top" }),
  );
  ctx.set(
    3,
    2,
    FRONT + 2,
    mat.block("oak_trapdoor", { facing: "south", open: "true", half: "top" }),
  );
}

function chimney(ctx: BuildContext, rubble: Material): void {
  for (let y = -1; y <= 5; y += 1)
    for (const x of [0, 1]) ctx.set(x, y, -6, rubble);
  for (let y = 5; y <= 7; y += 1)
    for (const x of [1, 2]) ctx.set(x, y, -6, rubble);
  for (let y = 7; y <= 9; y += 1) ctx.set(1, y, -6, rubble);
  ctx.set(0, 6, -6, ctx.mat.stairs("cobblestone_stairs", { ascend: "right" }));
  ctx.set(2, 8, -6, ctx.mat.stairs("cobblestone_stairs", { ascend: "left" }));
  ctx.set(1, 10, -6, "cobblestone_wall");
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
