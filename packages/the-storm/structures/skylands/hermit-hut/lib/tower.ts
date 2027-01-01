/** Crooked tower house: stone below, a lurching timber storey, a bent hat of a roof and a clock in its brow. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { clockRooms } from "./tower-clocks.ts";
import { door, lamp, path, plants, roundel, turf, woodpile } from "./yard.ts";

export function tower(ctx: BuildContext): void {
  turf(ctx);
  groundFloor(ctx);
  upperFloor(ctx);
  hat(ctx);
  clockDormer(ctx);
  lean(ctx);
  clockRooms(ctx);
  sundial(ctx);

  path(ctx, [
    [0, 2],
    [0, 3],
    [0, 4],
    [1, 4],
    [1, 5],
    [1, 6],
    [-1, 3],
  ]);
  plants(ctx, [
    [-3, 3, "poppy"],
    [5, 1, "oxeye_daisy"],
    [5, 0, "short_grass"],
    [-1, 5, "short_grass"],
    [-5, 3, "short_grass"],
    [5, -4, "fern"],
    [3, 2, "fern"],
  ]);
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
  door(ctx, [0, 1], "right");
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
    frame: "stripped_spruce_log",
    infill: mat.noise(
      [
        ["calcite", 6],
        ["mushroom_stem", 3],
      ],
      { scale: 3 },
    ),
    postsAt: {
      front: [0, 7],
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
  // The Skywrights' mark, looking out over the yard.
  roundel(ctx, { axis: "x", plane: 4, at: -1, y: 6 });
  craft.window(up.faces.left, { at: 2, w: 1, h: 2, y: 2 });
  craft.window(up.faces.back, { at: 5, w: 1, h: 2, y: 2 });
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
  ctx.set(3, 18, -2, mat.axis("dark_oak_log", "x"));
  lamp(ctx, [3, 17, -2], true);
}

/** Half width of the clock's stepped surround at each row above its foot. */
const FACE = [1, 2, 2, 2, 1] as const;

/**
 * A clock as broad as the brow of the house, standing one block proud and up
 * through the eave under its own little gable.
 */
function clockDormer(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [row, half] of FACE.entries())
    for (let dx = -half; dx <= half; dx += 1) {
      const [x, y] = [1 + dx, 5 + row];
      const ring = Math.hypot(dx, row - 2) > 1.5;
      ctx.set(x, y, 2, "smooth_quartz");
      ctx.set(x, y, 3, ring ? "waxed_cut_copper" : ctx.AIR);
    }
  // The hands, three o'clock and always wrong.
  ctx.set(1, 7, 3, "dark_oak_fence");
  ctx.set(1, 8, 3, "dark_oak_fence");
  ctx.set(2, 7, 3, "dark_oak_fence");
  for (let z = 1; z <= 3; z += 1) {
    for (const [x, y, ascend] of [
      [-2, 9, "right"],
      [-1, 10, "right"],
      [0, 11, "right"],
      [2, 11, "left"],
      [3, 10, "left"],
      [4, 9, "left"],
    ] as const)
      ctx.set(x, y, z, mat.stairs("dark_oak_stairs", { ascend }));
    ctx.set(1, 11, z, "dark_oak_planks");
  }
  for (const x of [-1, 3]) ctx.set(x, 9, 2, "dark_oak_planks");
  for (const x of [0, 1, 2]) ctx.set(x, 10, 2, "stripped_spruce_wood[axis=x]");
}

/** A sundial in the grass: twelve stones, a slanting post and its plinth. */
function sundial(ctx: BuildContext): void {
  const { mat } = ctx;
  const [x0, z0] = [-4, 4];
  for (const [dx, dz] of [
    [0, -2],
    [1, -1],
    [2, 0],
    [1, 1],
    [0, 2],
    [-1, 1],
    [-2, 0],
    [-1, -1],
  ] as const)
    if (Math.hypot(x0 + dx, z0 + dz) < 7.6)
      ctx.set(
        x0 + dx,
        -1,
        z0 + dz,
        dx === 0 || dz === 0 ? "waxed_cut_copper" : "polished_andesite",
      );
  ctx.set(x0, -1, z0, "chiseled_stone_bricks");
  ctx.set(x0, 0, z0, "stone_brick_wall");
  ctx.set(x0, 1, z0, mat.block("waxed_lightning_rod", { facing: "up" }));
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
