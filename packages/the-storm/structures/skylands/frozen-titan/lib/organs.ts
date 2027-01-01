/** The rooms in the trunk: belly, spine, shoulder and the chest of the heart. */
import { cells, each, type Forge, type Limb } from "./form.ts";
import { chamber, dig, rungs } from "./cut.ts";
import { CLEAR, DEEP_ICE, ICE, steel, TRIM } from "./plate.ts";

const DARK = "polished_blackstone_bricks";

/** The boiler room: cold now, but it once drove everything above. */
function belly(f: Forge): void {
  const shape: Limb = {
    from: [0, 0, 0],
    to: [0, 7, 0],
    size: () => [8.6, 6.7],
    power: 4,
  };
  chamber(f, shape, {
    wall: ([, y]) => (y % 3 === 0 ? TRIM : DARK),
    floor: () => "polished_blackstone",
    ceiling: (x) => (x % 3 === 0 ? TRIM : "deepslate_tiles"),
  });
  const boiler: Limb = {
    from: [5, 0, -2],
    to: [5, 6, -2],
    size: (s) => [
      3.3 - Math.max(0, s - 4) * 0.7,
      3.3 - Math.max(0, s - 4) * 0.7,
    ],
    power: 2,
  };
  f.cast(boiler, ({ along }) =>
    Math.round(along) % 3 === 2 ? "waxed_copper_block" : "waxed_exposed_copper",
  );
  f.box([5, 5], [7, 9], [-2, -2], "waxed_copper_block");
  f.box([4, 6], [1, 2], [1, 1], "iron_bars");
  f.box([4, 6], [1, 2], [0, 0], "ochre_froglight");
  f.box([4, 6], [0, 0], [1, 1], DARK);
  f.box([4, 6], [3, 3], [1, 1], DARK);
  for (const z of [3, 5]) f.box([7, 8], [0, 0], [z, z], "coal_block");
  f.box([8, 8], [1, 1], [3, 5], "coal_block");
  f.box([8, 8], [0, 0], [3, 5], "coal_block");
  f.set([2, 0, 5], "barrel[facing=up]");
  f.set([2, 1, 5], "soul_lantern");
  f.set([-7, 0, -4], "chest[facing=east]");
  f.set([-7, 0, -3], "barrel[facing=up]");
  f.set([-7, 1, -3], "soul_lantern");
  f.set([0, 7, 3], "soul_lantern[hanging=true]");
  f.set([-4, 7, -3], "soul_lantern[hanging=true]");
}

/** Three ladders behind the heart, with a landing at every few vertebrae. */
function spine(f: Forge): void {
  dig(f, [-1, 1], [0, 2], [-8, -7]);
  f.box([-1, 1], [-1, -1], [-10, -7], TRIM);
  for (const [low, high] of [
    [0, 6],
    [8, 13],
    [15, 20],
    [22, 24],
  ] as const) {
    dig(f, [-2, 2], [low, high], [-10, -9]);
    f.box([-2, 2], [low - 1, low - 1], [-10, -9], "bone_block");
    f.box([0, 0], [low, high], [-11, -11], "bone_block");
  }
  for (const y of [5, 12, 19]) f.set([0, y, -11], "sea_lantern");
  rungs(f, [2, 0, -10], 8, "south");
  rungs(f, [-2, 8, -10], 15, "south");
  rungs(f, [2, 15, -10], 22, "south");
  // A window on the third landing: you see the heart before you can reach it.
  f.box([-1, 1], [16, 17], [-8, -8], CLEAR);
}

/** The armourer's store in the shoulder, and the passage that leads there. */
function shoulder(f: Forge): void {
  const shape: Limb = {
    from: [18, 22, -1],
    to: [18, 26, -1],
    size: (s) => [5 - s * 0.25, 6.6 - s * 0.3],
    power: 3,
  };
  chamber(f, shape, {
    wall: ([, y]) => (y === 24 ? "polished_andesite" : "smooth_stone"),
    floor: (x, z) => ((x + z) % 2 === 0 ? "polished_andesite" : "smooth_stone"),
    ceiling: () => "stripped_dark_oak_wood",
  });
  dig(f, [3, 12], [22, 24], [-10, -9]);
  dig(f, [12, 14], [22, 24], [-10, -6]);
  f.box([3, 12], [21, 21], [-10, -9], "bone_block");
  f.box([12, 14], [21, 21], [-10, -6], "bone_block");
  f.set([8, 25, -9], "sea_lantern");
  // The head of the shoulder joint, half sunk in the far wall.
  const joint: Limb = {
    from: [21, 21, 2],
    to: [21, 26, 2],
    size: (s) => {
      const r = Math.sqrt(Math.max(0, 9.5 - (s - 2.5) ** 2 * 1.4));
      return [r + 0.1, r + 0.1];
    },
    power: 2,
  };
  each(joint, ({ at }) => {
    if (at[1] > 21) f.set(at, at[1] === 24 ? TRIM : "waxed_copper_block");
  });
  f.set([21, 22, -4], "smithing_table");
  f.set([21, 22, -5], "grindstone[face=floor,facing=west]");
  f.set([20, 22, -6], "barrel[facing=up]");
  f.set([20, 23, -6], "lantern");
  f.set([15, 22, 3], "chest[facing=east]");
  f.set([17, 22, 4], "iron_block");
  f.set([18, 22, 4], "iron_block");
  f.set([17, 23, 4], "lantern");
}

/** From the shoulder up to the chin, inside the muscle of the neck. */
function neckStair(f: Forge): void {
  for (let i = 0; i < 9; i += 1) {
    const x = 13 - i;
    const y = 22 + i;
    dig(f, [x, x], [y, y + 3], [0, 2]);
    f.box([x, x], [y - 1, y - 1], [0, 2], "polished_deepslate");
    f.box([x, x], [y, y], [0, 2], `${TRIM}_stairs[facing=west,half=bottom]`);
  }
  f.set([10, 29, 1], "sea_lantern");
}

/** How far out a rib stands at a height. */
function ribReach(y: number): number {
  return Math.round(10 - Math.max(0, y - 17) ** 1.5 * 0.45);
}

/** Ribs up both sides of the chest, curving in toward the top. */
function ribs(f: Forge): void {
  for (const side of [-1, 1])
    for (const z of [-2, 2, 6])
      for (let y = 11; y <= 22; y += 1) {
        const [a, b] = [side * ribReach(y + 1), side * (ribReach(y) + 1)];
        f.box([Math.min(a, b), Math.max(a, b)], [y, y], [z, z], "bone_block");
      }
}

/** The balcony under the throat, and the stair down along the back ribs. */
function balcony(f: Forge): void {
  const deck = "polished_deepslate";
  f.box([-2, 5], [18, 18], [-7, -5], deck);
  f.box([-3, 5], [18, 18], [-4, -4], TRIM);
  f.box([6, 6], [18, 18], [-7, -4], TRIM);
  f.box([-3, 6], [19, 19], [-4, -4], "polished_deepslate_wall");
  f.box([6, 6], [19, 19], [-7, -4], "polished_deepslate_wall");
  for (const x of [-2, 5])
    f.box([x, x], [11, 17], [-4, -4], "waxed_copper_block");
  for (let i = 0; i < 8; i += 1) {
    const x = -3 - i;
    const y = 18 - i;
    dig(f, [x, x], [y + 1, y + 4], [-7, -5]);
    f.box([x, x], [11, y - 1], [-7, -5], deck);
    f.box([x, x], [y, y], [-7, -5], `${TRIM}_stairs[facing=east,half=bottom]`);
    if (i < 5) f.box([x, x], [11, Math.min(y + 2, 19)], [-4, -4], deck);
  }
  // The foot of the stair turns into the room.
  dig(f, [-11, -9], [11, 14], [-4, -3]);
  dig(f, [-11, -11], [11, 14], [-7, -5]);
  f.box([-11, -9], [10, 10], [-4, -3], deck);
  f.box([-11, -11], [10, 10], [-7, -5], deck);
  f.set([-12, 13, -3], "sea_lantern");
  f.set([-7, 17, -8], "sea_lantern");
}

/** The frozen heart: ice round a light, hung on copper arteries. */
function heart(f: Forge): void {
  cells([-5, 5], [12, 22], [-3, 7], (at) => {
    const [x, y, z] = [at[0], at[1] - 17.5, at[2] - 2];
    // Two lobes on top that run together in one point below.
    const lobe = Math.hypot(Math.abs(x) - 1.6, y - 1.2, z * 1.1);
    const cone = Math.hypot(x, z * 1.1) + Math.max(0, -y) * 0.95;
    const body = lobe < 2.5 || (y < 1 && y > -4 && cone < 3.9);
    if (!body) return;
    const core = lobe < 1.6 || (y < 0 && cone < 2.4);
    const vein = (at[0] + at[1] * 2 + at[2]) % 5 === 0;
    f.set(at, core ? "sea_lantern" : vein ? DEEP_ICE : CLEAR);
  });
  for (const [x, z] of [
    [-2, 2],
    [2, 2],
    [0, 0],
  ] as const)
    f.box([x, x], [20, 24], [z, z], "waxed_copper_block");
}

/** The chest: one high room, with the heart over the middle of the floor. */
function chest(f: Forge): void {
  const shape: Limb = {
    from: [0, 11, 0],
    to: [0, 23, 0],
    size: (s) => [11.2 - Math.max(0, s - 7) * 0.85, 7.6],
    power: 4,
  };
  chamber(f, shape, {
    wall: (at) => (f.grain(at, 4, 9) > 0.5 ? ICE : steel(f, at)),
    floor: (x, z) => {
      const r = Math.hypot(x, z - 2);
      if (r < 1.5) return "sea_lantern";
      const crack =
        Math.abs(Math.sin(Math.atan2(x, z - 2) * 3 + r * 0.3)) < 0.17;
      if (crack) return DEEP_ICE;
      return Math.round(r) % 4 === 0 ? TRIM : "polished_deepslate";
    },
    ceiling: () => ICE,
  });
  ribs(f);
  heart(f);
  balcony(f);
  f.box([-2, 2], [11, 11], [6, 7], DARK);
  f.box(
    [-1, 1],
    [11, 11],
    [5, 5],
    `polished_blackstone_brick_stairs[facing=south,half=bottom]`,
  );
  f.set([0, 12, 7], "vault[facing=north]");
  for (const x of [-2, 2]) f.set([x, 12, 7], "soul_lantern");
  for (const [x, z] of [
    [9, -6],
    [-8, 6],
    [8, 6],
  ] as const)
    f.set([x, 11, z], "soul_lantern");
}

/** The throat: a shaft from the head to the balcony. */
function throat(f: Forge): void {
  dig(f, [-3, -3], [19, 30], [-7, -7]);
  rungs(f, [-3, 19, -7], 31, "south");
}

export function rooms(f: Forge): void {
  belly(f);
  chest(f);
  spine(f);
  shoulder(f);
  // The collar shows inside the skull: line it like the rest of the head.
  cells([-6, 6], [31, 33], [-8, 6], ([x, y, z]) => {
    const rim = Math.abs(x) === 6 || z === -8 || z === 6;
    if (rim && !f.bare([x, y, z])) f.set([x, y, z], "quartz_bricks");
  });
  neckStair(f);
  f.box([-5, 5], [30, 30], [-7, 5], "smooth_quartz");
  f.box([4, 5], [30, 30], [0, 2], "smooth_quartz");
  f.box([5, 5], [30, 30], [0, 2], `${TRIM}_stairs[facing=west,half=bottom]`);
  throat(f);
}
