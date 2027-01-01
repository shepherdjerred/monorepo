/** The airship's hold: boiler aft, crew's bunks, and cargo lashed to the frames. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { hollow } from "./hull-shape.ts";
import type { Style } from "./style.ts";

const FLOOR = -4;
const CEILING = -2;
/** Frames standing proud of the planking, each with a beam under the deck. */
const RIBS = [-7, -2, 7, 11];

export function hold(ctx: BuildContext, s: Style): void {
  engine(ctx, s);
  for (const z of RIBS) frame(ctx, s, z);
  cargo(ctx);
  bunks(ctx);
  for (const z of [-5, 0, 9]) s.hang(0, CEILING, z);
}

/** Sets a block only in the hold's open air, so stores never pierce the hull. */
function stow(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  state: string,
): void {
  if (hollow(ctx, x, y, z)) ctx.set(x, y, z, ctx.mat.block(state));
}

/** A beam under the deck and a knee down each side of the hull. */
function frame(ctx: BuildContext, s: Style, z: number): void {
  const edge = (y: number): number => {
    let x = 0;
    while (hollow(ctx, x + 1, y, z)) x += 1;
    return x;
  };
  const knees = [FLOOR, FLOOR + 1].map((y) => [y, edge(y)] as const);
  for (const [y, x] of knees)
    for (const side of [-x, x]) ctx.set(side, y, z, ctx.mat.axis(s.dark, "y"));
  const beam = edge(CEILING);
  for (let x = -beam; x <= beam; x += 1)
    ctx.set(x, CEILING, z, ctx.mat.axis(s.dark, "x"));
}

/** A copper boiler, geared to the shaft that drives both screws. */
function engine(ctx: BuildContext, s: Style): void {
  for (const [x, y, z] of cellsIn([-1, FLOOR, -14, 1, FLOOR + 1, -12]))
    stow(ctx, [x, y, z], x === 0 ? "waxed_copper_block" : "waxed_cut_copper");
  ctx.set(
    0,
    FLOOR,
    -12,
    ctx.mat.block("blast_furnace", { facing: "south", lit: "true" }),
  );
  ctx.set(0, FLOOR + 1, -12, "waxed_copper_grate");
  for (let z = -14; z <= -10; z += 1)
    stow(ctx, [0, CEILING, z], "waxed_cut_copper");
  for (let x = -3; x <= 3; x += 1)
    if (hollow(ctx, x, CEILING, -9))
      ctx.set(x, CEILING, -9, ctx.mat.axis(s.frame, "x"));
  ctx.set(0, CEILING, -9, "waxed_chiseled_copper");
  stow(ctx, [2, FLOOR, -10], "coal_block");
  stow(ctx, [2, FLOOR, -9], "coal_block");
  stow(ctx, [-2, FLOOR, -10], "barrel[facing=up]");
  stow(ctx, [-2, FLOOR, -9], "smithing_table");
}

/** Bales and barrels, lashed down with a chain from frame to frame. */
function cargo(ctx: BuildContext): void {
  for (const [x, z, low, high] of [
    [2, -6, "barrel[facing=up]", "orange_wool"],
    [2, -5, "hay_block", "hay_block"],
    [2, -4, "barrel[facing=west]", "barrel[facing=up]"],
    [2, -3, "white_wool", "composter"],
    [2, 8, "white_wool", "orange_wool"],
    [2, 9, "barrel[facing=up]", "barrel[facing=west]"],
    [2, 10, "hay_block", "white_wool"],
    [-2, 8, "barrel[facing=up]", "hay_block"],
    [-2, 9, "chest[facing=east]", ""],
    [-2, 10, "barrel[facing=east]", "barrel[facing=up]"],
  ] as const) {
    stow(ctx, [x, FLOOR, z], low);
    if (high !== "") stow(ctx, [x, FLOOR + 1, z], high);
  }
  const lash = ctx.mat.axis("iron_chain", "z");
  for (const z of [-6, -5, -4, -3]) stow(ctx, [2, CEILING, z], lash);
  for (const x of [-2, 2])
    for (const z of [8, 9, 10]) stow(ctx, [x, CEILING, z], lash);
}

/** Two berths end to end, each under a shelf. */
function bunks(ctx: BuildContext): void {
  for (const z of [-6, -4]) {
    stow(ctx, [-2, FLOOR, z], "cyan_bed[part=head,facing=north]");
    stow(ctx, [-2, FLOOR, z + 1], "cyan_bed[part=foot,facing=north]");
  }
}
