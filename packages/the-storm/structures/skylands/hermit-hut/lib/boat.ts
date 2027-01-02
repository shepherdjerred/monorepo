/** A wrecked skiff, rolled keel-up, propped on stone and lived in ever since. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { chartRoom } from "./boat-cabin.ts";
import { gunwale, hull, inHull, KEEL, STEM, STERN, WALL } from "./boat-hull.ts";
import { lookout } from "./boat-yard.ts";
import { door, path, plants, roundel, turf } from "./yard.ts";

const HALF_LENGTH = 8;

/** The longer plot: 17 by 13, rounded at the corners. */
const onPlot = (x: number, z: number): boolean =>
  Math.hypot(Math.max(0, Math.abs(x) - 3), z) < 7.6;

/** Box 17x13: x -8 to 8, z -6 to 6. Bow to the right. */
export function boat(ctx: BuildContext): void {
  turf(ctx);
  for (const [x, , z] of cellsIn([-HALF_LENGTH, 0, -6, HALF_LENGTH, 0, 6]))
    if (onPlot(x, z)) {
      ctx.set(x, -1, z, "grass_block");
      ctx.fill({ x, y: -3, z, w: 1, h: 2, d: 1 }, "dirt");
    }
  footing(ctx);
  hull(ctx);
  front(ctx);
  stern(ctx);
  chartRoom(ctx);
  lookout(ctx);
  path(ctx, [
    [-3, 3],
    [-3, 4],
    [-2, 4],
    [-2, 5],
    [-1, 5],
    [-1, 6],
    [0, 6],
    [-4, 4],
  ]);
  plants(ctx, [
    [7, 1, "fern"],
    [5, 2, "azure_bluet"],
    [3, 3, "short_grass"],
    [7, -4, "short_grass"],
    [-8, 1, "fern"],
    [-7, 2, "azure_bluet"],
    [-4, 6, "azure_bluet"],
    [-6, 3, "short_grass"],
  ]);
  // Terrain may rise a little around the plot: keep the yard clear.
  for (const [x, y, z] of cellsIn([-HALF_LENGTH, 0, -6, HALF_LENGTH, 5, 6]))
    if (onPlot(x, z) && ctx.get(x, y, z) === ctx.KEEP)
      ctx.set(x, y, z, ctx.AIR);
}

/** Rubble under her in plan, a wall under the gunwale, and a plank floor. */
function footing(ctx: BuildContext): void {
  const rubble = ctx.mat.noise(
    [
      ["cobblestone", 4],
      ["mossy_cobblestone", 3],
      ["stone_bricks", 2],
    ],
    { scale: 2 },
  );
  for (const [x, , z] of cellsIn([STERN, 0, -6, STEM, 0, 3])) {
    const low = z > KEEL ? gunwale(x) : 0;
    // The wall stands one in from the planking, which overhangs it.
    if (!inHull(x, low, low > 0 ? z + 1 : z)) continue;
    ctx.fill({ x, y: -3, z, w: 1, h: 3, d: 1 }, rubble);
    if (low === 0) continue;
    const wall =
      x === STERN ||
      !inHull(x, low, z + 2) ||
      !inHull(x + 1, gunwale(x + 1), z + 1);
    ctx.fill({ x, y: 0, z, w: 1, h: low, d: 1 }, wall ? rubble : ctx.AIR);
  }
}

/** The stone front: door, a round copper window and dark props. */
function front(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [x, z] of [
    [STERN, WALL - 1],
    [-4, WALL],
    [-2, WALL],
  ] as const)
    for (let y = 0; y <= 2; y += 1)
      ctx.set(x, y, z, mat.axis("dark_oak_log", "y"));
  door(ctx, [-3, WALL], "left");
  ctx.set(-3, 2, WALL, mat.axis("dark_oak_log", "x"));
  roundel(ctx, { axis: "z", plane: WALL, at: 0, y: 1 });
  ctx.set(-5, 1, WALL, "glass_pane");
}

/** A flat transom with two lights, and her rudder on its copper pintles. */
function stern(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([STERN, 0, -5, STERN, 6, 2]))
    if (inHull(x, y, z) && inHull(x, y, z + 1) && inHull(x, y, z - 1))
      ctx.set(x, y, z, "stripped_spruce_wood[axis=y]");
  for (const z of [KEEL - 2, KEEL + 2]) ctx.set(STERN, 4, z, "glass_pane");
  const post = STERN - 1;
  for (let y = 1; y <= 7; y += 1)
    ctx.set(post, y, KEEL, mat.axis("dark_oak_log", "y"));
  for (const y of [2, 6]) ctx.set(post, y, KEEL, "waxed_cut_copper");
  // The blade was widest at its foot, which is now its head.
  const blade = post - 1;
  for (let y = 4; y <= 6; y += 1) ctx.set(blade, y, KEEL, "dark_oak_planks");
  for (const [y, half] of [
    [3, "top"],
    [7, "bottom"],
  ] as const)
    ctx.set(
      blade,
      y,
      KEEL,
      mat.stairs("dark_oak_stairs", { ascend: "right", half }),
    );
}
