/** A wrecked skiff turned keel-up on a stone footing and lived in ever since. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { garden, gallows, path, plants, turf, woodpile } from "./yard.ts";

const TRANSOM = 2;
const STEM = -6;
const RISE = 6.4;

/** Half breadth of the upturned hull at height `y` above its gunwale. */
function half(y: number, z: number): number {
  const t = Math.max(0, (TRANSOM - 2 - z) / (TRANSOM - 2 - STEM + 0.4));
  const plan = 1 - t ** 2.3;
  const top = RISE * (1 - 0.18 * t * t);
  if (y >= top || plan <= 0) return -1;
  return 4.6 * plan * (1 - (y / top) ** 2.3) ** 0.62;
}

/** Inside the upturned hull, which sits a block up on its footing. */
const inHull = (x: number, y: number, z: number): boolean =>
  Math.abs(x - 0.5) < half(y - 1, z);

export function boat(ctx: BuildContext): void {
  const { mat } = ctx;
  turf(ctx);
  footing(ctx);
  planking(ctx);
  // Keel along the crown, turned down at the stem.
  for (let z = STEM + 1; z <= TRANSOM + 1; z += 1)
    ctx.set(0, 7, z, mat.axis("dark_oak_log", "z"));
  for (let y = 1; y <= 7; y += 1)
    ctx.set(0, y, STEM, mat.axis("dark_oak_log", "y"));
  ctx.set(0, 8, TRANSOM + 1, mat.axis("dark_oak_log", "y"));
  front(ctx);
  stovepipe(ctx);
  cabin(ctx);

  path(ctx, [
    [0, 3],
    [0, 4],
    [0, 5],
    [-1, 5],
    [-1, 6],
    [1, 4],
  ]);
  garden(ctx, { x: 2, z: 4, w: 3, d: 2 });
  woodpile(ctx, { x: -5, z: -2, rows: [3, 2], log: "spruce_log" });
  // Salvage: her old mast for a washing line, the rudder leant on the hull.
  for (let y = 0; y <= 2; y += 1) ctx.set(5, y, 1, "spruce_fence");
  ctx.set(5, 0, -1, mat.axis("stripped_spruce_log", "z"));
  ctx.set(5, 0, -2, mat.axis("stripped_spruce_log", "z"));
  ctx.set(5, 3, 1, "lantern[hanging=false]");
  ctx.set(-4, 0, 4, "barrel[facing=up]");
  ctx.set(-4, 0, 3, "barrel[facing=south]");
  ctx.set(-3, 0, 4, "water_cauldron[level=3]");
  gallows(ctx, -5, 5, 1);
  plants(ctx, [
    [1, 3, "fern"],
    [-5, 1, "azure_bluet"],
    [5, -4, "short_grass"],
    [-4, -5, "fern"],
    [4, -5, "azure_bluet"],
    [-5, 3, "short_grass"],
    [3, 6, "azure_bluet"],
  ]);
}

/** A rubble footing in the hull's plan, with a plank floor inside it. */
function footing(ctx: BuildContext): void {
  const rubble = ctx.mat.noise(
    [
      ["cobblestone", 4],
      ["mossy_cobblestone", 3],
      ["stone_bricks", 2],
    ],
    { scale: 2 },
  );
  for (const [x, , z] of cellsIn([-5, 0, STEM, 4, 0, TRANSOM])) {
    const u = Math.abs(x);
    const h = half(0, z + 0.5);
    if (u > h + 0.2) continue;
    for (let y = -3; y <= 0; y += 1) ctx.set(x, y, z, rubble);
    const room = u < h - 1.1 && z < TRANSOM && u < half(0, z - 0.6) - 0.4;
    if (!room) continue;
    ctx.set(x, 0, z, ctx.AIR);
    ctx.set(x, -1, z, (x + 12) % 3 === 0 ? "dark_oak_planks" : "spruce_planks");
  }
}

const SPRUCE: Kit = {
  full: "spruce_planks",
  stairs: "spruce_stairs",
  slab: "spruce_slab",
};
const DARK: Kit = {
  full: "dark_oak_planks",
  stairs: "dark_oak_stairs",
  slab: "dark_oak_slab",
};
const PATCH: Kit = {
  full: "oak_planks",
  stairs: "oak_stairs",
  slab: "oak_slab",
};

/** A faded copper sheer strake, then bleached boards, dark ribs and a patch. */
function plank(x: number, y: number, z: number): Kit {
  if (y === 1) return { full: "waxed_weathered_cut_copper" };
  if (y === 2) return { full: "smooth_quartz" };
  if (x > 0 && y >= 3 && y <= 4 && z >= -3 && z <= -2) return PATCH;
  return z === -1 || z === -5 ? DARK : SPRUCE;
}

/** The hull's shell, and the air under it. */
function planking(ctx: BuildContext): void {
  fitSolid(ctx, {
    bounds: [-6, 1, STEM - 1, 6, 8, TRANSOM],
    inside: (x, y, z) =>
      inHull(x, y, z) &&
      !(Math.abs(x - 0.5) < half(y - 1 + 1.1, z - 1.2) - 1.05 && z < TRANSOM),
    kit: plank,
  });
  for (const [x, y, z] of cellsIn([-4, 1, STEM, 4, 6, TRANSOM]))
    if (inHull(x + 0.5, y + 0.5, z + 0.5) && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, ctx.AIR);
}

/** The transom's boards and studs, inside the rim of the planking. */
function transom(ctx: BuildContext): void {
  const stud = ctx.mat.axis("dark_oak_log", "y");
  for (const [x, y, z] of cellsIn([-5, 1, TRANSOM, 5, 7, TRANSOM])) {
    const u = Math.abs(x);
    if (u + 1 > half(y - 0.5, TRANSOM) || u > half(y + 0.5, TRANSOM)) continue;
    ctx.set(x, y, z, u === 2 ? stud : "stripped_spruce_wood[axis=y]");
  }
}

/** The transom: timbered, glazed, with the door under a scrap of copper. */
function front(ctx: BuildContext): void {
  const { mat } = ctx;
  transom(ctx);
  for (const x of [-1, 1])
    for (let y = 0; y <= 2; y += 1)
      ctx.set(x, y, TRANSOM, mat.axis("dark_oak_log", "y"));
  for (const [y, h] of [
    [0, "lower"],
    [1, "upper"],
  ] as const)
    ctx.set(
      0,
      y,
      TRANSOM,
      mat.block("spruce_door", { facing: "north", half: h, hinge: "left" }),
    );
  ctx.set(0, 2, TRANSOM, mat.axis("dark_oak_log", "x"));
  for (const x of [-1, 0, 1])
    ctx.set(
      x,
      3,
      TRANSOM + 1,
      mat.stairs("waxed_weathered_cut_copper_stairs", { ascend: "back" }),
    );
  for (const x of [-3, 3]) {
    ctx.set(x, 2, TRANSOM, "glass_pane");
    ctx.set(
      x,
      1,
      TRANSOM + 1,
      mat.block("spruce_trapdoor", { half: "top", facing: "south" }),
    );
  }
  for (const x of [-1, 0, 1])
    ctx.set(x, 4, TRANSOM, x === 0 ? "glass_pane" : "waxed_cut_copper");
  ctx.set(0, 5, TRANSOM, "waxed_cut_copper");
  ctx.set(0, 3, TRANSOM, "waxed_cut_copper");
}

/** A crooked pipe of brick and copper out of her starboard side. */
function stovepipe(ctx: BuildContext): void {
  const { mat } = ctx;
  const masonry = mat.noise(
    [
      ["bricks", 3],
      ["cobblestone", 2],
      ["mossy_cobblestone", 1],
    ],
    { scale: 2 },
  );
  for (let y = -2; y <= 4; y += 1)
    for (const z of [-4, -3]) ctx.set(4, y, z, masonry);
  for (let y = 4; y <= 7; y += 1) ctx.set(4, y, -4, masonry);
  for (let y = 7; y <= 9; y += 1) ctx.set(3, y, -4, masonry);
  ctx.set(4, 5, -3, mat.stairs("brick_stairs", { ascend: "back" }));
  ctx.set(4, 8, -4, mat.stairs("brick_stairs", { ascend: "left" }));
  ctx.set(3, 10, -4, "brick_wall");
  ctx.set(3, 11, -4, mat.block("brick_slab", { type: "bottom" }));
}

function cabin(ctx: BuildContext): void {
  const { mat } = ctx;
  ctx.set(3, 0, -3, mat.block("furnace", { facing: "west", lit: "true" }));
  ctx.set(
    3,
    0,
    -4,
    ctx.get(3, 0, -4) === ctx.AIR ? "cobblestone" : "mossy_cobblestone",
  );
  ctx.set(-2, 0, -4, mat.block("green_bed", { part: "head", facing: "north" }));
  ctx.set(-2, 0, -3, mat.block("green_bed", { part: "foot", facing: "north" }));
  ctx.set(0, 0, -4, mat.block("chest", { facing: "south" }));
  ctx.set(
    2,
    0,
    0,
    mat.stairs("spruce_stairs", { ascend: "right", half: "top" }),
  );
  ctx.set(2, 1, 0, "candle[candles=2,lit=true]");
  ctx.set(2, 0, 1, mat.stairs("spruce_stairs", { ascend: "front" }));
  ctx.set(-3, 0, 0, "bookshelf");
  ctx.set(-3, 0, 1, "barrel[facing=up]");
  ctx.set(-3, 1, 1, "potted_fern");
  hangLantern(ctx, -3);
  hangLantern(ctx, 0);
}

/** Hangs a lantern from the ridge, in the highest free cell with a roof on it. */
function hangLantern(ctx: BuildContext, z: number): void {
  for (let y = 6; y >= 4; y -= 1) {
    const roofed = ctx.get(0, y + 1, z) !== ctx.AIR;
    if (roofed && ctx.get(0, y, z) === ctx.AIR) {
      ctx.set(0, y, z, "lantern[hanging=true]");
      return;
    }
  }
}
