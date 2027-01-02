import {
  across,
  arrival,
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

const PALE = "smooth_quartz";
const STONE = "polished_diorite";
const DESK = "stripped_dark_oak_wood";

/** A seated scribe of stone, six high, bent over a desk toward the nave. */
function scribe(f: Frame, side: 1 | -1, z: number): void {
  const at = (d: number): number => 13 + side * d;
  const span = (a: number, b: number): readonly [number, number] =>
    side > 0 ? [at(a), at(b)] : [at(b), at(a)];
  const inward = side > 0 ? "west" : "east";
  // Chair, legs, body, head.
  f.fill(span(7, 9), [0, 1], [z - 1, z + 1], STONE);
  f.fill(span(9, 9), [2, 5], [z - 1, z + 1], STONE);
  f.fill(span(7, 8), [2, 4], [z - 1, z + 1], "calcite");
  // A hood, and a copper mask deep inside it.
  f.fill(span(7, 8), [5, 7], [z - 1, z + 1], "calcite");
  f.fill(span(7, 7), [5, 6], [z, z], "waxed_chiseled_copper");
  for (const arm of [z - 1, z + 1])
    f.fill(span(5, 6), [3, 3], [arm, arm], "calcite");
  // The desk, the book and the light to write by.
  f.fill(span(5, 5), [0, 2], [z - 2, z + 2], DESK);
  f.put(at(5), 3, z, `lectern[facing=${inward}]`);
  f.put(at(5), 3, z + 2, "candle[candles=4,lit=true]");
  f.put(at(5), 3, z - 2, "candle[candles=3,lit=true]");
}

/** The fifth chair is empty, and its desk is pushed over. */
function empty(f: Frame, z: number): void {
  f.fill([4, 6], [0, 1], [z - 1, z + 1], STONE);
  f.fill([4, 4], [2, 5], [z - 1, z + 1], STONE);
  f.fill([9, 9], [0, 0], [z - 2, z], DESK);
  f.put(8, 0, z + 2, DESK);
  f.put(7, 0, z + 1, "candle[candles=1,lit=false]");
  f.put(5, 2, z, "chest[facing=east]");
}

/** Blue and white tiles in squares of two, with a white path between. */
function tiles(x: number, z: number): string {
  if (Math.abs(x - 13) <= 1) return PALE;
  const odd = (Math.floor(x / 2) + Math.floor((z + 40) / 2)) % 2 === 0;
  return odd ? "blue_concrete" : "quartz_bricks";
}

/** A pointed vault in stone ribs: it springs from the walls at y 9. */
function vaulting(f: Frame): void {
  across([LEFT, RIGHT], [-15, 9], (x, z) => {
    const d = Math.abs(x - 13);
    const low = Math.round(12 - (d / 10) ** 2 * 2.6);
    const rib = (z + 40) % 5 === 2;
    for (let y = rib ? low - 1 : low; y <= 12; y += 1)
      f.put(x, y, z, rib ? "smooth_sandstone" : "cut_sandstone");
    if (d === 0 && !rib && (z + 40) % 5 === 0)
      f.put(x, 12, z, "ochre_froglight");
  });
}

/** The rule of the house, on the back wall: a great tablet of blue lines. */
function tablet(f: Frame): void {
  f.fill([9, 17], [1, 9], [-15, -15], PALE);
  for (const [y, end] of [
    [7, 16],
    [5, 14],
    [3, 16],
  ] as const)
    f.fill([10, end], [y, y], [-15, -15], "blue_concrete");
  f.fill([9, 17], [0, 0], [-15, -14], STONE);
  for (const x of [9, 17]) f.put(x, 1, -14, "waxed_copper_lantern");
}

/** The Scriptorium: four stone scribes at work, and an empty chair. */
export const scriptorium: Part = (ctx, place) => {
  const f = frame(ctx, place);
  const wall = f.mat.noise(
    [
      ["smooth_sandstone", 4],
      ["cut_sandstone", 3],
    ],
    { scale: 4 },
  );
  room(f, [-15, 15], { wall, floor: tiles, ceiling: () => "cut_sandstone" });
  vaulting(f);
  arrival(f, wall, "chiseled_sandstone");
  exit(f, "chiseled_sandstone");
  const rail = "sandstone_wall";
  gallery(f, 15, {
    deck: "smooth_sandstone",
    edge: "chiseled_sandstone",
    rail,
    gap: [11, 15],
  });
  for (const x of [5, 21])
    f.fill([x, x], [0, 6], [10, 10], "chiseled_sandstone");
  flight(
    f,
    { xs: [11, 15], count: 8, sides: [10, 16] },
    { stair: "smooth_sandstone_stairs", body: "smooth_sandstone" },
  );
  for (const z of [1, -5, -11]) scribe(f, 1, z);
  scribe(f, -1, 1);
  empty(f, -5);
  tablet(f);
  for (const x of [8, 18]) f.put(x, 12, 13, "ochre_froglight");
  for (const [x, z] of [
    [5, 13],
    [21, 13],
    [13, 14],
    [5, 7],
    [21, 7],
  ] as const) {
    f.put(x, 0, z, rail);
    f.put(x, 1, z, "lantern");
  }
  f.spots(
    ["riddle", 13, 0, -5],
    ["mark", 16, 0, 1],
    ["mark", 16, 0, -5],
    ["mark", 16, 0, -11],
    ["mark", 10, 0, 1],
    ["guard", 13, 0, -12],
    ["guard", 5, 0, -9],
    ["guard", 22, 0, -8],
  );
};
