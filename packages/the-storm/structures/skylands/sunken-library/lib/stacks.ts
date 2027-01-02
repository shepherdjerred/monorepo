import {
  arrival,
  disc,
  exit,
  flight,
  frame,
  gallery,
  room,
  type Frame,
  type Part,
  type Range,
} from "./frame.ts";

const OAK = "stripped_dark_oak_wood";

/** One bay of a shelf: mostly books, here and there a gap with a few. */
function books(f: Frame, x: number, y: number, z: number): string {
  const full = f.grain(x * 7, z * 7 + y * 5, 2);
  return full > 0.78 ? "chiseled_bookshelf[facing=south]" : "bookshelf";
}

/** A shelf across the room, five high, in a dark frame. */
function shelf(f: Frame, xs: Range, z: number): void {
  for (let x = xs[0]; x <= xs[1]; x += 1) {
    const post = (x - xs[0]) % 4 === 0 || x === xs[1];
    for (let y = 0; y <= 5; y += 1)
      f.put(x, y, z, post || y === 5 ? OAK : books(f, x, y, z));
    if (post) f.put(x, 6, z, "dark_oak_slab[type=bottom]");
  }
}

/** The catalogue: a round tower of drawers that goes up through the lamps. */
function catalogue(f: Frame): void {
  for (let y = 0; y <= 11; y += 1)
    disc([10, 4], 2.6, (x, z, r) => {
      const band = y % 4 === 0;
      if (band) f.put(x, y, z, "waxed_cut_copper");
      else if (r > 1.5) f.put(x, y, z, books(f, x, y, z));
      else f.put(x, y, z, OAK);
    });
  for (const [x, z] of [
    [10, 7],
    [10, 1],
    [7, 4],
    [13, 4],
  ] as const) {
    f.put(x, 4, z, "waxed_cut_copper");
    f.put(x, 5, z, "lantern");
    f.put(x, 3, z, "lantern[hanging=true]");
  }
}

/** A stretch of shelf that came down, and the reader who was under it. */
function fallen(f: Frame): void {
  f.fill([12, 15], [0, 6], [-5, -5], f.air);
  for (const [x, y, z] of [
    [12, 0, -4],
    [13, 0, -4],
    [13, 0, -3],
    [14, 0, -3],
    [14, 0, -4],
    [13, 1, -4],
    [15, 0, -6],
    [14, 0, -6],
  ] as const)
    f.put(x, y, z, "bookshelf");
  f.put(12, 0, -3, `${OAK}[axis=x]`);
  f.put(11, 0, -3, "skeleton_skull[rotation=5]");
  f.put(10, 0, -3, "lantern");
}

function beams(x: number, z: number): string {
  if (x % 5 === 3) return OAK;
  return z % 2 === 0 ? "spruce_planks" : "stripped_spruce_wood";
}

/** Lamps on long chains, each over the middle of an aisle. */
function lamps(f: Frame): void {
  for (const z of [7, -2, -7, -12])
    for (const x of [5, 13, 21]) {
      f.fill([x, x], [9, 11], [z, z], "iron_chain");
      f.put(x, 8, z, "lantern[hanging=true]");
    }
}

/** Small tables between the shelves. */
function tables(f: Frame): void {
  f.put(6, 0, 7, "dark_oak_fence");
  f.put(6, 1, 7, "dark_oak_slab[type=bottom]");
  f.put(5, 0, 7, "dark_oak_stairs[facing=west,half=bottom]");
  f.put(16, 0, 12, "barrel[facing=up]");
  f.put(17, 0, 12, "barrel[facing=up]");
  f.put(16, 1, 12, "lantern");
  f.put(6, 0, 12, "lantern");
  f.put(22, 0, -13, "chest[facing=west]");
  f.put(21, 0, -14, "lantern");
}

/** The Stacks: shelves that send you from one wall to the other and back. */
export const stacks: Part = (ctx, place) => {
  const f = frame(ctx, place);
  const wall = f.mat.noise(
    [
      ["cut_sandstone", 3],
      ["sandstone", 2],
      ["smooth_sandstone", 2],
    ],
    { scale: 3 },
  );
  room(f, [-15, 15], {
    wall,
    floor: (x, z) =>
      (x + z * 2) % 5 === 0 ? "dark_oak_planks" : "spruce_planks",
    ceiling: beams,
  });
  arrival(f, wall, OAK);
  exit(f, OAK);
  const rail = "dark_oak_fence";
  gallery(f, 15, { deck: "dark_oak_planks", edge: OAK, rail, gap: [20, 23] });
  for (const x of [7, 15]) f.fill([x, x], [0, 6], [10, 10], OAK);
  flight(
    f,
    { xs: [20, 23], count: 8, sides: [19] },
    { stair: "dark_oak_stairs", body: OAK },
  );
  shelf(f, [3, 18], 0);
  shelf(f, [8, 23], -5);
  shelf(f, [3, 18], -10);
  catalogue(f);
  fallen(f);
  lamps(f);
  tables(f);
  f.spots(
    ["riddle", 13, 0, -8],
    ["mark", 17, 0, 4],
    ["mark", 5, 0, -3],
    ["mark", 20, 0, -8],
    ["mark", 6, 0, -13],
    ["guard", 20, 0, 1],
    ["guard", 5, 0, -6],
    ["guard", 20, 0, -13],
  );
};
