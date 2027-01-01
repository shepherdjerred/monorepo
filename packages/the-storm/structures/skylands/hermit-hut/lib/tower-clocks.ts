/** The clockmaker's rooms: one pendulum through both floors, and no two clocks agree. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { lamp } from "./yard.ts";

/** The pendulum's place in plan. */
const SWING = [0, -2] as const;

export function clockRooms(ctx: BuildContext): void {
  bedroom(ctx);
  workshop(ctx);
  movement(ctx);
  pendulum(ctx);
  hatch(ctx);
}

/**
 * A tall-case clock against a wall, `height` blocks to its dial. The dial is
 * the sawn end of a birch log and the hand is a lever.
 */
function tallClock(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  height: number,
  hand: { facing: "south" | "west"; up: boolean },
): void {
  const { mat } = ctx;
  const { facing, up } = hand;
  for (let y = 0; y < height; y += 1)
    ctx.set(x, y, z, mat.axis("stripped_dark_oak_log", "y"));
  ctx.set(x, height, z, mat.axis("birch_log", facing === "south" ? "z" : "x"));
  ctx.set(x, height + 1, z, "dark_oak_slab[type=bottom]");
  ctx.set(
    facing === "south" ? x : x - 1,
    height,
    facing === "south" ? z + 1 : z,
    mat.block("lever", { face: "wall", facing, powered: (!up).toString() }),
  );
}

/** Below: the hearth among the clocks, and a bench for mending them. */
function workshop(ctx: BuildContext): void {
  const { mat } = ctx;
  ctx.fill({ x: -2, y: 4, z: -4, w: 5, h: 1, d: 5 }, "spruce_planks");
  ctx.set(-1, 0, -5, "campfire[lit=true]");
  ctx.set(-1, 1, -5, ctx.AIR);
  tallClock(ctx, [-2, -4], 2, { facing: "south", up: true });
  tallClock(ctx, [0, -4], 1, { facing: "south", up: false });
  tallClock(ctx, [1, -4], 2, { facing: "south", up: false });
  tallClock(ctx, [2, 0], 1, { facing: "west", up: true });
  ctx.set(-2, 0, 0, "smithing_table");
  ctx.set(-2, 1, 0, "candle[candles=3,lit=true]");
  ctx.set(-2, 0, -1, mat.block("stonecutter", { facing: "east" }));
  ctx.set(1, 3, -1, mat.block("bell", { attachment: "ceiling" }));
  for (let y = 0; y <= 5; y += 1)
    ctx.set(2, y, -3, mat.block("ladder", { facing: "west" }));
}

/** Above: a narrow bed under the works, with the books under the hatch. */
function bedroom(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const [x, y, z] of cellsIn([-1, 5, -3, 2, 8, 0]))
    ctx.set(x, y, z, ctx.AIR);
  for (const [x, y, z] of cellsIn([-2, 9, -4, 3, 9, 1]))
    if (ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, ctx.AIR);
  ctx.set(-1, 5, 0, mat.block("brown_bed", { part: "head", facing: "south" }));
  ctx.set(-1, 5, -1, mat.block("brown_bed", { part: "foot", facing: "south" }));
  ctx.set(-1, 5, -3, "bookshelf");
  ctx.set(2, 5, 0, mat.block("lectern", { facing: "west" }));
  // The round window needs the wall behind it open.
  ctx.set(3, 6, -1, ctx.AIR);
}

/** The back of the great clock: a copper wheel in the front wall. */
function movement(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([0, 6, 1, 2, 8, 1])) {
    const off = Math.abs(x - 1) + Math.abs(y - 7);
    const part = [
      "waxed_chiseled_copper",
      "waxed_copper_grate",
      "waxed_cut_copper",
    ];
    ctx.set(x, y, z, part[off] ?? ctx.KEEP);
  }
}

/** Hung from a beam in the roof, through the floor, to a lit copper bob. */
function pendulum(ctx: BuildContext): void {
  const { mat } = ctx;
  const [x0, z0] = SWING;
  for (let x = -2; x <= 3; x += 1)
    ctx.set(x, 9, z0, mat.axis("stripped_spruce_log", "x"));
  for (let y = 2; y <= 8; y += 1)
    ctx.set(x0, y, z0, mat.axis("waxed_copper_chain", "y"));
  ctx.set(x0, 1, z0, mat.block("waxed_copper_bulb", { lit: "true" }));
  lamp(ctx, [2, 8, z0], true);
}

/** Boards over the bookcase; one is a hatch, with the savings behind it. */
function hatch(ctx: BuildContext): void {
  const { mat } = ctx;
  for (const x of [-2, 0, 1, 2, 3])
    for (const z of [-4, -3]) ctx.set(x, 9, z, "spruce_planks");
  ctx.set(-1, 9, -3, mat.block("spruce_trapdoor", { facing: "east" }));
  ctx.set(-1, 9, -4, mat.block("chest", { facing: "south" }));
  ctx.set(-1, 10, -4, mat.block("dark_oak_slab", { type: "top" }));
}
