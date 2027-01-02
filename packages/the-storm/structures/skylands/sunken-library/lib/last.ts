import {
  across,
  arrival,
  flight,
  frame,
  gallery,
  room,
  type Frame,
  type Part,
} from "./frame.ts";

const RED = "smooth_red_sandstone";
const SHELF = "bookshelf";
const DARK = "polished_blackstone_bricks";

/** Shelves for walls: they go up past the light. */
function shelves(f: Frame): void {
  across([3, 23], [-24, 9], (x, z) => {
    if (x !== 3 && x !== 23) return;
    const post = (z + 40) % 4 === 0;
    for (let y = 0; y <= 11; y += 1)
      f.put(x, y, z, post || y % 4 === 3 ? DARK : SHELF);
  });
}

/** Pillars of red stone, each with a lamp on its inner side. */
function pillars(f: Frame): void {
  for (const z of [0, -7, -14])
    for (const x of [7, 19]) {
      f.fill([x - 1, x + 1], [0, 0], [z - 1, z + 1], DARK);
      f.fill([x, x], [1, 11], [z, z], "cut_red_sandstone");
      f.fill([x - 1, x + 1], [11, 11], [z - 1, z + 1], DARK);
      const inner = x < 13 ? x + 1 : x - 1;
      f.put(inner, 4, z, "waxed_cut_copper");
      f.put(inner, 3, z, "waxed_copper_lantern[hanging=true]");
      f.put(inner, 5, z, "waxed_copper_lantern");
    }
}

/** One cell of the open page: a margin, and lines that give light. */
function page(d: number, y: number): string {
  const line = y % 2 === 0 && y > 3 && y < 10;
  const end = y === 6 ? 5 : 7;
  return line && d >= 2 && d <= end ? "ochre_froglight" : "smooth_quartz";
}

/** The open book: two pages nine high, still being read. */
function openBook(f: Frame): void {
  for (let d = -9; d <= 9; d += 1) {
    const reach = Math.abs(d);
    const z = -22 + Math.round(reach * 0.34);
    f.fill([13 + d, 13 + d], [1, 11], [-24, z - 1], "blue_concrete");
    if (reach === 9) continue;
    for (let y = 2; y <= 10; y += 1)
      f.put(13 + d, y, z, reach === 0 ? "waxed_copper_block" : page(reach, y));
  }
  f.fill([13, 13], [0, 1], [-21, -18], "cyan_concrete");
}

/** The dais before the book, and the vault on it. */
function dais(f: Frame): void {
  f.fill([8, 18], [0, 0], [-23, -14], DARK);
  f.fill(
    [9, 17],
    [0, 0],
    [-13, -13],
    "polished_blackstone_brick_stairs[facing=north,half=bottom]",
  );
  f.fill([10, 16], [1, 1], [-20, -18], DARK);
  f.fill(
    [11, 15],
    [1, 1],
    [-17, -17],
    "polished_blackstone_brick_stairs[facing=north,half=bottom]",
  );
  f.put(13, 2, -18, "vault[facing=south]");
  for (const x of [10, 16]) f.put(x, 2, -18, "candle[candles=4,lit=true]");
}

/** The last reader's chair, turned to the book. */
function reader(f: Frame): void {
  f.put(16, 1, -15, "dark_oak_stairs[facing=south,half=bottom]");
  f.put(17, 1, -15, "barrel[facing=up]");
  f.put(17, 2, -15, "candle[candles=1,lit=true]");
  f.put(5, 0, 7, "chest[facing=south]");
  f.put(6, 0, 7, "lantern");
  f.put(12, 0, 12, "lantern");
  f.put(5, 0, 13, "lantern");
  f.put(19, 0, 13, "lantern");
}

/** A dark roof with long red beams, so that the book is the light. */
function roof(x: number): string {
  return Math.abs(x - 13) % 6 === 0
    ? "cut_red_sandstone"
    : "polished_blackstone";
}

/** The Last Page: a long dark hall, and one open book at the end. */
export const last: Part = (ctx, place) => {
  const f = frame(ctx, place);
  room(f, [-24, 14], {
    wall: RED,
    floor: (x, z) => {
      if (x === 13) return "cyan_concrete";
      if (Math.abs(x - 13) < 3) return RED;
      return x % 4 === 3 && z % 4 === 0 ? "cut_red_sandstone" : DARK;
    },
    ceiling: roof,
  });
  arrival(f, RED, "cut_red_sandstone");
  shelves(f);
  const rail = "red_sandstone_wall";
  gallery(f, 14, {
    deck: DARK,
    edge: "cut_red_sandstone",
    rail,
    gap: [19, 22],
  });
  for (const x of [7, 14])
    f.fill([x, x], [0, 6], [10, 10], "cut_red_sandstone");
  flight(
    f,
    { xs: [19, 22], count: 8, sides: [18] },
    { stair: "smooth_red_sandstone_stairs", body: RED },
  );
  pillars(f);
  dais(f);
  openBook(f);
  reader(f);
  f.put(16, GALLERY_LAMP, 12, "ochre_froglight");
  f.put(8, GALLERY_LAMP, 12, "ochre_froglight");
  f.spots(
    ["hall", 13, 0, -6],
    ["reader", 13, 1, -15],
    ["rise", 5, 0, -4],
    ["rise", 21, 0, -4],
    ["rise", 5, 0, -11],
    ["rise", 21, 0, -11],
  );
};
const GALLERY_LAMP = 12;
