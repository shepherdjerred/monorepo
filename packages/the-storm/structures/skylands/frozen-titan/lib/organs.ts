/** The rooms in the trunk: belly, spine, shoulder and the chest of the heart. */
import { cells, each, type Forge, type Limb } from "./form.ts";
import { chamber, dig } from "./cut.ts";
import { CLEAR, DEEP_ICE, ICE, steel, TRIM } from "./plate.ts";
import { BELLY } from "./poses.ts";
import { flight, landing, type Make } from "./stairs.ts";

const DARK = "polished_blackstone_bricks";
const DECK = "polished_deepslate";
const VERTEBRA: Make = {
  tread: `${TRIM}_stairs`,
  stone: "bone_block",
  tall: 4,
};
const GULLET: Make = { tread: `${TRIM}_stairs`, stone: DECK, tall: 3 };

/** The boiler room: cold now, but it once drove everything above. */
function belly(f: Forge): void {
  chamber(f, BELLY, {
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

/** Three flights behind the heart, back and forth between two landings. */
function spine(f: Forge): void {
  const well = [-12, -9] as const;
  const [inner, outer] = [-10, -12];
  dig(f, [-6, -4], [0, 2], [-8, -7]);
  landing(f, VERTEBRA, { xs: [-6, -5], zs: well, y: 0 });
  flight(f, VERTEBRA, { at: [-4, 0, inner], face: "east", rise: 8 });
  landing(f, VERTEBRA, { xs: [4, 5], zs: well, y: 8 });
  flight(f, VERTEBRA, { at: [3, 8, outer], face: "west", rise: 7 });
  landing(f, VERTEBRA, { xs: [-6, -4], zs: well, y: 15 });
  flight(f, VERTEBRA, { at: [-3, 15, inner], face: "east", rise: 7 });
  landing(f, VERTEBRA, { xs: [4, 5], zs: well, y: 22 });
  for (const [x, y] of [
    [-5, 4],
    [0, 8],
    [4, 12],
    [0, 15],
    [-5, 19],
    [3, 26],
  ] as const)
    f.set([x, y, y > 25 ? -11 : -13], "sea_lantern");
  // A window on the last flight: you see the heart before you can reach it.
  f.box([-1, 1], [19, 20], [-8, -8], CLEAR);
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
  dig(f, [6, 12], [22, 24], [-10, -9]);
  dig(f, [12, 14], [22, 24], [-10, -6]);
  f.box([6, 12], [21, 21], [-10, -9], "bone_block");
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
  f.box([17, 18], [22, 22], [4, 4], "polished_diorite");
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
  const rail = "polished_deepslate_wall";
  f.box([-1, 1], [18, 18], [-7, -4], DECK);
  f.box([-2, 1], [18, 18], [-3, -3], TRIM);
  f.box([-2, 1], [19, 19], [-3, -3], rail);
  for (const x of [-2, 2, 7])
    f.box([x, x], [11, 17], [-3, -3], "waxed_copper_block");
  for (let i = 0; i < 8; i += 1) {
    const x = -2 - i;
    const y = 18 - i;
    dig(f, [x, x], [y + 1, y + 4], [-7, -5]);
    f.box([x, x], [11, y - 1], [-7, -5], DECK);
    f.box([x, x], [y, y], [-7, -5], `${TRIM}_stairs[facing=east,half=bottom]`);
    if (i < 6) f.box([x, x], [11, Math.min(y + 2, 19)], [-4, -4], DECK);
  }
  // The foot of the stair turns into the room.
  dig(f, [-11, -8], [11, 14], [-4, -3]);
  dig(f, [-11, -10], [11, 14], [-7, -5]);
  f.box([-11, -8], [10, 10], [-4, -3], DECK);
  f.box([-11, -10], [10, 10], [-7, -5], DECK);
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

/** The throat: two flights from the head down to the balcony. */
function throat(f: Forge): void {
  // The lower flight stands in the chest, on a wall of its own.
  f.box([2, 7], [18, 24], [-7, -6], ICE);
  for (let x = 2; x <= 7; x += 1)
    f.box([x, x], [18, x + 19], [-3, -3], x % 2 === 0 ? TRIM : DECK);
  landing(f, GULLET, { xs: [8, 9], zs: [-7, -4], y: 25 });
  flight(f, GULLET, { at: [2, 19, -5], face: "east", rise: 6, base: 18 });
  flight(f, GULLET, { at: [7, 25, -7], face: "west", rise: 6 });
  f.set([10, 27, -5], "sea_lantern");
  f.set([4, 28, -8], "sea_lantern");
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
  f.icy(
    [17, 22, -2],
    [
      [16, 22, -5],
      [19, 22, -4],
      [18, 22, 0],
      [16, 22, 1],
    ],
  );
  f.spots(
    ["heart", 0, 11, 0],
    ["ember", 8, 11, -5],
    ["ember", -7, 11, 5],
    ["ember", 7, 11, 5],
    ["add", -9, 11, 0],
    ["add", 9, 11, 0],
    ["add", 4, 11, -6],
  );
  // The floor of the head is ours, and the air above it is the head's.
  f.ctx.spot("rest", 0, 31 + f.lift, -3);
}
