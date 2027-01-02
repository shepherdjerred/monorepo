import {
  across,
  arrival,
  disc,
  exit,
  flight,
  frame,
  gallery,
  LEFT,
  RIGHT,
  room,
  type Frame,
  type Part,
} from "./frame.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

const BRICK = "stone_bricks";
const BOWL = [13, -4] as const;

/** Water two deep over everything that is not built up. */
function flood(f: Frame): void {
  f.fill([LEFT, RIGHT], [0, 1], [-15, 15], "water");
}

/** Where the causeway runs: from the stair, round the bowl, to the well. */
function onCauseway(x: number, z: number): boolean {
  const r = Math.hypot(x - BOWL[0], z - BOWL[1]);
  if (r > 5.6 && r <= 8.2) return z > BOWL[1] - 3 || x < BOWL[0];
  return x >= 18 && z >= 1 && z <= 4;
}

/** A worn walk just above the water. */
function causeway(f: Frame, stone: Material): void {
  across([LEFT, RIGHT], [-15, 4], (x, z) => {
    if (onCauseway(x, z)) f.fill([x, x], [0, 1], [z, z], stone);
  });
}

/** The dry well round the way out: two steps down, behind a kerb. */
function dryWell(f: Frame): void {
  f.fill([LEFT, 8], [0, 1], [-15, -8], BRICK);
  f.fill([LEFT, 6], [0, 1], [-14, -10], f.air);
  f.fill([7, 7], [1, 1], [-13, -11], f.air);
  const step = "stone_brick_stairs[facing=east,half=bottom]";
  f.fill([7, 7], [0, 0], [-13, -11], step);
  f.fill([8, 8], [1, 1], [-13, -11], step);
  f.put(4, 0, -14, "barrel[facing=up]");
  f.put(4, 1, -14, "lantern");
}

/** A great bowl on a foot, filled by a fall from the cracked roof. */
function bowl(f: Frame): void {
  disc(BOWL, 4.4, (x, z, r) => {
    if (r <= 1.6) f.fill([x, x], [0, 3], [z, z], "chiseled_stone_bricks");
    if (r <= 2.6) f.put(x, 3, z, "waxed_oxidized_cut_copper");
    if (r <= 3.6) f.put(x, 4, z, "waxed_oxidized_cut_copper");
    const rim = r > 3.4;
    f.put(
      x,
      5,
      z,
      rim ? "waxed_oxidized_copper" : r < 1.2 ? "sea_lantern" : BRICK,
    );
    f.put(x, 6, z, rim ? "waxed_oxidized_cut_copper" : "water");
  });
  // The spring sits in the roof; below it the water is already falling.
  across([BOWL[0], BOWL[0] + 1], [BOWL[1], BOWL[1]], (x, z) => {
    f.put(x, 12, z, "water");
    f.fill([x, x], [7, 11], [z, z], "water[level=8]");
  });
}

/** Shelves that the water took: only the upper boards still stand out. */
function drowned(f: Frame): void {
  for (const [x, z, tall] of [
    [5, 7, 4],
    [10, 8, 3],
    [15, 7, 5],
    [22, -6, 3],
    [21, -12, 5],
    [14, -14, 3],
  ] as const) {
    f.fill([x - 1, x + 1], [0, tall], [z, z], "bookshelf");
    f.fill(
      [x - 1, x + 1],
      [tall + 1, tall + 1],
      [z, z],
      "spruce_slab[type=bottom]",
    );
    for (const end of [x - 1, x + 1])
      f.fill([end, end], [0, tall], [z, z], "stripped_spruce_log[axis=y]");
  }
}

/** Somebody lived here on a raft of shelf boards for a while. */
function raft(f: Frame): void {
  f.fill([3, 7], [1, 1], [2, 5], "spruce_planks");
  f.put(4, 2, 4, "cyan_bed[part=foot,facing=west]");
  f.put(3, 2, 4, "cyan_bed[part=head,facing=west]");
  f.put(3, 2, 2, "barrel[facing=up]");
  f.put(3, 3, 2, "lantern");
  f.put(5, 2, 5, "crafting_table");
}

/** Ribs across the roof, green with damp. */
function ribs(_x: number, z: number): string {
  if (z % 6 === 0) return "chiseled_stone_bricks";
  return z % 2 === 0 ? "mossy_stone_bricks" : BRICK;
}

/** The Drowned Archive: a flooded hall round a bowl that never fills. */
export const cistern: Part = (ctx, place) => {
  const f = frame(ctx, place);
  const wall = f.mat.noise(
    [
      [BRICK, 4],
      ["mossy_stone_bricks", 3],
      ["cracked_stone_bricks", 2],
    ],
    { scale: 3 },
  );
  room(f, [-15, 15], {
    wall,
    floor: (x, z) =>
      x % 5 === 3 && z % 5 === 0 ? "sea_lantern" : "prismarine_bricks",
    ceiling: ribs,
  });
  flood(f);
  arrival(f, wall, "waxed_oxidized_cut_copper");
  exit(f, "waxed_oxidized_cut_copper");
  const rail = "mossy_stone_brick_wall";
  gallery(f, 15, {
    deck: BRICK,
    edge: "chiseled_stone_bricks",
    rail,
    gap: [20, 23],
  });
  for (const x of [5, 11, 17])
    f.fill([x, x], [0, 6], [10, 10], "chiseled_stone_bricks");
  flight(
    f,
    { xs: [20, 23], count: 6, sides: [19] },
    { stair: "stone_brick_stairs", body: BRICK },
  );
  causeway(f, wall);
  dryWell(f);
  bowl(f);
  drowned(f);
  raft(f);
  for (const x of [5, 13, 21])
    for (const z of [13, 6, -12]) f.put(x, 11, z, "lantern[hanging=true]");
  f.spots(
    ["echo", 13, 2, 3],
    ["mark", 18, 2, 1],
    ["mark", 8, 2, 1],
    ["mark", 6, 2, -4],
    ["mark", 9, 2, -10],
    ["guard", 14, 2, 3],
    ["guard", 20, 2, 2],
    ["guard", 7, 2, -7],
  );
};
