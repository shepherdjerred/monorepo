/** The book that stands in the sand, and the stair under it. */
import { across, frame, type Frame, type Part, type Range } from "./frame.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

const RIDGE = 15;
const LONG = 11;
const COPPER = "waxed_cut_copper";

/** Half width of the tent at a height, to the outside of the cover. */
function half(y: number): number {
  return (RIDGE - y) * 0.72 + 0.6;
}

/** The corner of the left cover that the sand has torn away. */
function torn(x: number, y: number, z: number): boolean {
  return x < 0 && y + (z - 2) * 0.8 > 11.5 + Math.sin(z * 2.1) * 1.2;
}

function coverBlock(f: Frame): Material {
  return f.mat.noise(
    [
      ["blue_concrete", 6],
      ["blue_terracotta", 3],
    ],
    { scale: 4 },
  );
}

/** Copper corners and a copper edge, like the binding of an old book. */
function bound(y: number, z: number): boolean {
  const edge = LONG - Math.abs(z);
  return edge === 0 || y === 0 || edge + y < 5;
}

/** Two covers leaning together, pages between them, and a room in the pages. */
function book(f: Frame): void {
  const blue = coverBlock(f);
  for (let y = 0; y <= RIDGE; y += 1) {
    const w = half(y);
    across([-12, 12], [-LONG, LONG], (x, z) => {
      const d = Math.abs(x);
      if (d > w) return;
      const cover = d > w - 1.7 || y >= RIDGE - 1;
      if (cover && !torn(x, y, z)) {
        f.put(x, y, z, bound(y, z) ? COPPER : blue);
      } else if (Math.abs(z) < LONG) {
        pages(f, [x, y, z], d < w - 3);
      }
    });
  }
}

/** One cell between the covers: a page edge, or the air of the room. */
function pages(
  f: Frame,
  [x, y, z]: readonly [number, number, number],
  deep: boolean,
): void {
  const even = x % 2 === 0;
  // Every second page reaches further out, so the gable is ribbed.
  const reach = even ? LONG - 1 : LONG - 2;
  if (Math.abs(z) > reach) return;
  const open = deep && Math.abs(z) < 8 && y < RIDGE - 4;
  f.put(x, y, z, open ? f.air : even ? "smooth_quartz" : "white_terracotta");
}

/** The floor of the room, and a footing that goes well into the sand. */
function footing(f: Frame): void {
  across([-11, 11], [-LONG, LONG], (x, z) => {
    f.fill([x, x], [-3, -2], [z, z], "cut_sandstone");
    const tile = Math.abs(x % 4) === 2 && Math.abs(z % 4) === 2;
    f.put(x, -1, z, tile ? COPPER : "smooth_sandstone");
  });
  // A blue runner leads from the door to the window; the stair is off it.
  f.fill([-1, 1], [-1, -1], [-7, LONG], "blue_concrete");
  f.fill([0, 0], [-1, -1], [-7, LONG], "smooth_quartz");
  f.fill([-3, 3], [-3, -1], [12, 16], "cut_sandstone");
  f.fill([-2, 2], [-1, -1], [12, 16], "smooth_sandstone");
}

/** The way in through the page edges, between two copper posts. */
function door(f: Frame): void {
  f.fill([-2, 2], [0, 5], [8, LONG], "smooth_quartz");
  f.fill([-2, 2], [0, 5], [LONG, LONG], COPPER);
  f.fill([-1, 1], [0, 3], [7, LONG], f.air);
  f.put(-1, 3, LONG, `${COPPER}_stairs[facing=west,half=top]`);
  f.put(1, 3, LONG, `${COPPER}_stairs[facing=east,half=top]`);
  for (const x of [-3, 3]) {
    f.fill([x, x], [0, 1], [13, 13], "chiseled_sandstone");
    f.put(x, 2, 13, "waxed_copper_lantern");
  }
}

/** The round copper window that every Skylands building has: right cover. */
function porthole(f: Frame): void {
  across([-3, 3], [-3, 3], (u, v) => {
    const r = Math.hypot(u, v);
    if (r > 3.3) return;
    const y = 6 + u;
    const face = Math.floor(half(y));
    const ring = r > 2.2;
    const glass = "light_blue_stained_glass";
    f.fill([3, face - 2], [y, y], [v, v], ring ? "smooth_quartz" : f.air);
    f.fill(
      [face - 1, face],
      [y, y],
      [v, v],
      ring ? "waxed_copper_block" : glass,
    );
    if (ring) f.put(face + 1, y, v, "waxed_copper_block");
  });
}

/** The back: a tall window between the pages, and the ribbon of the book. */
function backWindow(f: Frame): void {
  f.fill([-3, 3], [1, 8], [-10, -8], "smooth_quartz");
  for (const x of [-2, 0, 2]) {
    f.fill([x, x], [2, 7], [-10, -8], f.air);
    f.fill([x, x], [2, 7], [-9, -9], "cyan_stained_glass");
  }
  f.fill([-1, 1], [9, 13], [-12, -12], "cyan_concrete");
  f.fill([0, 1], [5, 8], [-12, -12], "cyan_concrete");
  f.fill([1, 2], [1, 4], [-12, -12], "cyan_concrete");
  f.fill([2, 2], [0, 0], [-12, -12], "cyan_concrete");
}

/** The stair: down the left side, toward the front, to the landing. */
function stair(f: Frame): void {
  const shell = "cut_sandstone";
  f.fill([-7, -2], [-12, -5], [0, 16], shell);
  for (let i = 0; i < 10; i += 1) {
    const z = i - 1;
    const y = -1 - i;
    f.fill([-7, -2], [y - 1, Math.min(-2, y + 5)], [z, z], shell);
    f.fill([-5, -3], [y + 1, Math.min(2, y + 4)], [z, z], f.air);
    f.fill(
      [-5, -3],
      [y, y],
      [z, z],
      "smooth_sandstone_stairs[facing=north,half=bottom]",
    );
  }
  f.fill([-5, -3], [-10, -7], [9, 14], f.air);
  f.fill([-5, -3], [-11, -11], [9, 14], "smooth_sandstone");
  f.fill([-2, -2], [-11, -11], [11, 13], COPPER);
  f.fill([-2, -2], [-10, -8], [11, 13], f.air);
  f.put(-4, -6, 11, "ochre_froglight");
  f.put(-4, -3, 6, "ochre_froglight");
  // A rail round the three open sides of the well.
  f.fill([-2, -2], [0, 0], [-1, 4], "sandstone_wall");
  f.fill([-6, -6], [0, 0], [-1, 4], "sandstone_wall");
  f.fill([-6, -2], [0, 0], [4, 4], "sandstone_wall");
}

/** The porter's desk, still waiting for a card. */
function desk(f: Frame): void {
  f.fill([4, 4], [0, 0], [-3, 0], "dark_oak_planks");
  f.put(4, 1, -3, "lectern[facing=west]");
  f.put(4, 1, 0, "waxed_copper_lantern");
  f.put(6, 0, -2, "dark_oak_stairs[facing=east,half=bottom]");
  f.fill([6, 6], [0, 1], [2, 5], "chiseled_bookshelf[facing=west]");
  f.put(6, 2, 3, "candle[candles=3,lit=true]");
  f.put(-6, 0, -5, "barrel[facing=up]");
  f.put(-6, 1, -5, "waxed_copper_lantern");
  f.put(0, RIDGE - 4, 0, "ochre_froglight");
  f.put(0, RIDGE - 4, -5, "ochre_froglight");
  f.put(0, RIDGE - 4, 5, "ochre_froglight");
}

/** Old walls under the sand, which still tie the ruins to the book. */
function buried(f: Frame): void {
  const row = (xs: Range, zs: Range) => {
    f.fill(xs, [-3, -3], zs, "cut_sandstone");
  };
  row([11, 16], [7, 8]);
  row([-17, -11], [2, 2]);
  row([11, 14], [-11, -11]);
  row([14, 14], [-14, -11]);
  row([-14, -11], [-11, -11]);
  row([-14, -14], [-13, -11]);
  row([-15, 7], [16, 16]);
  for (const x of [-7, 7]) row([x, x], [16, 19]);
}

/** Loose pages stuck in the sand, and what is left of a colonnade. */
function ruins(f: Frame): void {
  for (const [x, z, tall] of [
    [16, 8, 7],
    [-17, 2, 5],
    [14, -14, 4],
  ] as const)
    for (let y = -3; y <= tall; y += 1) {
      const lean = Math.floor(Math.max(0, y) / 3);
      const wide = y === tall ? 2 : 4;
      const bent = y > 0 && y % 3 === 0 ? 1 : 0;
      f.fill([x, x + wide], [y, y], [z - lean, z - lean + bent], "calcite");
      if (y > 0 && y < tall && y % 2 === 1)
        f.fill([x + 1, x + 3], [y, y], [z - lean, z - lean], "blue_concrete");
    }
  for (const [x, z, tall] of [
    [7, 20, 5],
    [-7, 20, 3],
    [-15, 15, 2],
    [-14, -13, 4],
  ] as const) {
    f.fill([x - 1, x + 1], [-3, 0], [z - 1, z + 1], "cut_sandstone");
    f.fill([x, x], [1, tall], [z, z], "chiseled_sandstone");
    f.put(x, tall + 1, z, "smooth_sandstone_slab[type=bottom]");
  }
}

/** Unseen lights along the covers and by the ruins, against night spawns. */
function glow(f: Frame): void {
  const spots: [number, number, number][] = [
    [15, 1, -11],
    [18, 2, 9],
    [-14, 1, 3],
    [7, 2, 18],
    [-7, 2, 18],
    [-15, 3, 14],
    [-17, 2, 15],
    [18, 9, 6],
    [16, 6, -15],
    [-15, 7, 1],
    [-14, 2, -11],
  ];
  for (const y of [1, 7, 12, 16])
    for (const z of [-11, -4, 4, 11])
      for (const s of [-1, 1]) spots.push([s * Math.ceil(half(y) + 1), y, z]);
  const open = (x: number, y: number, z: number) =>
    f.ctx.get(x, y, z) === f.ctx.KEEP;
  for (const [x, top, z] of spots) {
    let y = top;
    while (y > 0 && open(x, y - 1, z)) y -= 1;
    if (y > 0 && open(x, y, z)) f.put(x, y, z, "light[level=15]");
  }
}

/** The entrance: everything that shows above the sand. */
export const entrance: Part = (ctx, place) => {
  const f = frame(ctx, place);
  footing(f);
  book(f);
  porthole(f);
  backWindow(f);
  door(f);
  stair(f);
  desk(f);
  buried(f);
  ruins(f);
  glow(f);
  f.spots(["start", 0, 0, 3], ["door", 0, 0, 12]);
};
