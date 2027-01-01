/** Crooked tower house: stone below, a lurching timber storey, a bent hat of a roof. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { garden, gallows, path, plants, turf, woodpile } from "./yard.ts";

export function tower(ctx: BuildContext): void {
  turf(ctx);
  groundFloor(ctx);
  upperFloor(ctx);
  hat(ctx);
  lean(ctx);
  rooms(ctx);

  path(ctx, [
    [0, 2],
    [0, 3],
    [0, 4],
    [1, 4],
    [1, 5],
    [1, 6],
    [-1, 3],
  ]);
  garden(ctx, { x: 3, z: 3, w: 3, d: 2 });
  plants(ctx, [
    [-2, 4, "fern"],
    [-3, 3, "poppy"],
    [5, 1, "oxeye_daisy"],
    [5, 0, "short_grass"],
    [-1, 5, "short_grass"],
    [3, 5, "poppy"],
    [-5, 3, "short_grass"],
    [5, -4, "fern"],
  ]);
  gallows(ctx, -5, 5, 1);
}

/** Ground floor: 7x7 rubble, x -3..3, z -5..1. */
function groundFloor(ctx: BuildContext): void {
  const { mat } = ctx;
  const stone = mat.gradient(
    ["mossy_cobblestone", "cobblestone", "cobblestone", "stone_bricks"],
    { axis: "y", from: -1, to: 4, jitter: 0.25 },
  );
  ctx.fill({ x: -3, y: -3, z: -5, w: 7, h: 3, d: 7 }, stone);
  ctx.fill({ x: -2, y: -1, z: -4, w: 5, h: 1, d: 5 }, "spruce_planks");
  for (const [x, y, z] of cellsIn([-3, 0, -5, 3, 3, 1])) {
    const side = Math.abs(x) === 3;
    const end = z === -5 || z === 1;
    if (side && end) ctx.set(x, y, z, mat.axis("dark_oak_log", "y"));
    else ctx.set(x, y, z, side || end ? stone : ctx.AIR);
  }
  // Battered feet on the two lower corners.
  for (const [x, z, ascend] of [
    [-4, -4, "right"],
    [-4, 0, "right"],
    [-2, 2, "back"],
    [2, 2, "back"],
  ] as const)
    ctx.set(x, 0, z, mat.stairs("cobblestone_stairs", { ascend }));
  for (const [y, half] of [
    [0, "lower"],
    [1, "upper"],
  ] as const)
    ctx.set(
      0,
      y,
      1,
      mat.block("spruce_door", { facing: "north", half, hinge: "right" }),
    );
  ctx.set(0, 2, 1, mat.axis("dark_oak_log", "x"));
  for (const x of [-1, 0, 1])
    ctx.set(x, 2, 2, mat.stairs("dark_oak_stairs", { ascend: "back" }));
  ctx.set(3, 1, -2, "glass_pane");
  ctx.set(3, 2, -2, "glass_pane");
  ctx.set(
    4,
    0,
    -2,
    mat.stairs("cobblestone_stairs", { ascend: "left", half: "top" }),
  );
  ctx.set(4, 1, -2, "potted_cornflower");
  ctx.set(4, 3, -2, mat.stairs("dark_oak_stairs", { ascend: "left" }));
}

/** Upper storey: slid right and forward by one, so it visibly lurches. */
function upperFloor(ctx: BuildContext): void {
  const { mat, craft } = ctx;
  const fp = { x: -3, z: -5, w: 8, d: 8 };
  ctx.fill({ ...fp, y: 4, h: 1 }, "spruce_planks");
  const up = craft.walls({
    ...fp,
    y: 4,
    h: 5,
    frame: "dark_oak_log",
    infill: mat.noise(
      [
        ["calcite", 6],
        ["mushroom_stem", 3],
      ],
      { scale: 3 },
    ),
    postsAt: {
      front: [0, 2, 5, 7],
      back: [0, 3, 7],
      left: [0, 4, 7],
      right: [0, 4, 7],
    },
  });
  for (const [x, z, ascend] of [
    [-3, 2, "back"],
    [0, 2, "back"],
    [2, 2, "back"],
    [4, -5, "left"],
    [4, -1, "left"],
    [4, 2, "left"],
  ] as const)
    if (ctx.get(x, 3, z) === ctx.KEEP)
      ctx.set(x, 3, z, mat.stairs("dark_oak_stairs", { ascend, half: "top" }));
  craft.window(up.faces.front, {
    at: 3,
    w: 2,
    h: 2,
    y: 2,
    shutters: "spruce_trapdoor",
  });
  craft.window(up.faces.right, {
    at: 2,
    w: 1,
    h: 2,
    y: 2,
    shutters: "spruce_trapdoor",
  });
  craft.window(up.faces.left, { at: 2, w: 1, h: 2, y: 2 });
  craft.window(up.faces.back, { at: 5, w: 1, h: 2, y: 2 });
  for (const x of [0, 1])
    ctx.set(
      x,
      5,
      2,
      mat.stairs("spruce_stairs", { ascend: "back", half: "top" }),
    );
  ctx.fill({ x: -1, y: 4, z: -3, w: 4, h: 1, d: 4 }, "spruce_planks");
}

type Ring = readonly [x0: number, z0: number, size: number];

/** Roof rings, drifting right and back. */
const RINGS: readonly Ring[] = [
  [-4, -6, 10],
  [-3, -5, 8],
  [-2, -4, 6],
  [-2, -4, 6],
  [-1, -3, 4],
  [-1, -3, 4],
  [0, -3, 3],
  [1, -2, 2],
  [1, -2, 2],
  [2, -2, 1],
];

/** How far a cell lies inside a ring's edge; negative outside it. */
function depthIn([x0, z0, size]: Ring, x: number, z: number): number {
  return Math.min(x - x0, z - z0, x0 + size - 1 - x, z0 + size - 1 - z);
}

/** The way a roof stair on a ring's edge climbs. */
function slope([x0, z0, size]: Ring, x: number, z: number) {
  if (x === x0) return "right";
  if (x === x0 + size - 1) return "left";
  return z === z0 ? "front" : "back";
}

/** One course: stairs on the open edge, planks under the course above. */
function roofCourse(ctx: BuildContext, ring: Ring, i: number): void {
  const [x0, z0, size] = ring;
  const next = RINGS[i + 1];
  const y = 9 + i;
  for (const [x, , z] of cellsIn([
    x0,
    y,
    z0,
    x0 + size - 1,
    y,
    z0 + size - 1,
  ])) {
    const depth = depthIn(ring, x, z);
    if (depth > 1) continue;
    const wood =
      ctx.noise(x + y, z - y, { scale: 3, salt: 5 }) > 0.62
        ? "spruce"
        : "dark_oak";
    const covered = next !== undefined && depthIn(next, x, z) >= 0;
    if (covered || depth > 0) ctx.set(x, y, z, `${wood}_planks`);
    else if (size === 1) ctx.set(x, y, z, "dark_oak_fence");
    else
      ctx.set(
        x,
        y,
        z,
        ctx.mat.stairs(`${wood}_stairs`, { ascend: slope(ring, x, z) }),
      );
  }
}

/** Roof rings that slide sideways as they climb, ending in a drooped tip. */
function hat(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [i, ring] of RINGS.entries()) roofCourse(ctx, ring, i);
  // The tip flops over and carries a lantern.
  ctx.set(2, 18, -2, mat.axis("dark_oak_log", "x"));
  ctx.set(3, 17, -2, "lantern[hanging=true]");
  ctx.set(3, 18, -2, mat.axis("dark_oak_log", "x"));
  // A little dormer eye in the front slope.
  for (const x of [0, 1]) {
    ctx.set(x, 10, 1, "glass_pane");
    ctx.set(
      x,
      11,
      1,
      mat.stairs("spruce_stairs", { ascend: x === 0 ? "right" : "left" }),
    );
    ctx.set(
      x,
      11,
      0,
      mat.stairs("spruce_stairs", { ascend: x === 0 ? "right" : "left" }),
    );
  }
  for (const x of [-1, 2]) ctx.set(x, 10, 1, "dark_oak_planks");
}

/** Wood store on the left, and the chimney that gives the house its limp. */
function lean(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const z of [-4, 0])
    for (let y = 0; y <= 1; y += 1) ctx.set(-6, y, z, "spruce_fence");
  for (let z = -5; z <= 1; z += 1) {
    ctx.set(-6, 2, z, mat.block("spruce_slab", { type: "bottom" }));
    ctx.set(-5, 2, z, mat.block("spruce_slab", { type: "top" }));
    ctx.set(-4, 3, z, mat.block("spruce_slab", { type: "bottom" }));
  }
  ctx.set(-4, 0, -4, mat.axis("spruce_log", "x"));
  ctx.set(-4, 0, 0, mat.axis("spruce_log", "x"));
  woodpile(ctx, { x: -4, z: -3, rows: [3, 3], log: "spruce_log" });
  woodpile(ctx, { x: -5, z: -4, rows: [3, 1], log: "birch_log" });
  const brick = mat.noise(
    [
      ["cobblestone", 3],
      ["stone_bricks", 2],
      ["mossy_cobblestone", 1],
    ],
    { scale: 2 },
  );
  // Chimney up the back wall, stepping left, then right again.
  const steps: [number, number, number, number][] = [
    [-1, -6, -3, 6],
    [-2, -6, 5, 10],
    [-1, -6, 10, 13],
    [-2, -6, 13, 15],
  ];
  for (const [x, z, a, b] of steps)
    for (let y = a; y <= b; y += 1)
      for (const dx of [0, 1]) ctx.set(x + dx, y, z, brick);
  ctx.set(-2, 16, -6, "cobblestone_wall");
  ctx.set(-1, 16, -6, "campfire[lit=true,signal_fire=false]");
}

function rooms(ctx: BuildContext): void {
  const { mat } = ctx;
  // Below: hearth, table, stores. The ladder is in the back right corner.
  ctx.set(-1, 0, -5, "campfire[lit=true]");
  ctx.set(-1, 1, -5, ctx.AIR);
  ctx.set(-2, 0, -4, "barrel[facing=up]");
  ctx.set(-2, 1, -4, "potted_brown_mushroom");
  ctx.set(
    -2,
    0,
    0,
    mat.block("spruce_stairs", { facing: "west", half: "top" }),
  );
  ctx.set(-2, 1, 0, "candle[candles=2,lit=true]");
  ctx.set(-2, 0, -1, mat.stairs("spruce_stairs", { ascend: "back" }));
  ctx.set(2, 0, 0, "crafting_table");
  ctx.set(2, 0, -2, mat.block("chest", { facing: "west" }));
  ctx.set(-1, 3, -2, "lantern[hanging=true]");
  // Above: bed under the slope, books, a stool at the window.
  for (let y = 5; y <= 8; y += 1)
    for (let x = -1; x <= 2; x += 1)
      for (let z = -3; z <= 0; z += 1) ctx.set(x, y, z, ctx.AIR);
  for (let y = 0; y <= 5; y += 1)
    ctx.set(2, y, -3, mat.block("ladder", { facing: "west" }));
  ctx.set(-1, 5, -3, mat.block("brown_bed", { part: "head", facing: "north" }));
  ctx.set(-1, 5, -2, mat.block("brown_bed", { part: "foot", facing: "north" }));
  ctx.set(-1, 5, 0, "bookshelf");
  ctx.set(-1, 6, 0, "bookshelf");
  ctx.set(-1, 7, 0, "lantern[hanging=false]");
  ctx.set(1, 5, 0, mat.stairs("spruce_stairs", { ascend: "front" }));
}
