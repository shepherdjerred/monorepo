import { porch } from "./helix.ts";
import {
  COPPER,
  dado,
  drum,
  DRUM,
  GLASS,
  GRATE,
  Pen,
  SPARK,
  type Part,
} from "./pen.ts";

/** Walking level of the arena. */
const ARENA = 6;

/** Outer radius of the globe; it swells from the drum and closes overhead. */
function globe(y: number): number {
  return 16.4 * Math.sqrt(Math.max(0, 1 - ((y - 12) / 10) ** 2));
}

/** Twelve copper ribs, evenly spaced. */
function onRib(x: number, z: number, r: number): boolean {
  const turn = (Math.atan2(x, z) / Math.PI) * 6;
  return Math.abs(turn - Math.round(turn)) * r * 0.52 < 0.62;
}

/** One cell of the globe's skin. */
function skin(x: number, y: number, z: number): string | null {
  const r = Math.hypot(x, z);
  // Lamps where ribs and rings cross: the globe is the light of the island.
  if (onRib(x, z, r)) return y % 4 === 0 && y > 9 ? SPARK : COPPER;
  if (y === 12 || y === 6) return COPPER;
  if (y < 9) return null;
  // The pale panes are the ones that burn brightest at a distance.
  return y > 15 ? SPARK_GLASS : GLASS;
}
const SPARK_GLASS = "pink_stained_glass";

/** The globe: ceramic cup, violet glass, copper ribs. Nothing opens in it. */
function shell(p: Pen): void {
  for (let y = 5; y <= 21; y += 1) {
    const outer = globe(y);
    const above = y >= 12 ? globe(y + 1) : globe(y - 1);
    const inner = Math.min(outer - 1.3, above - 0.4);
    p.columns(outer, (x, z, r) => {
      if (r > inner) p.put(x, y, z, skin(x, y, z) ?? p.ceramic);
      else p.put(x, y, z, p.air);
    });
  }
  // The eye: the one part of the crown that the last fight takes away.
  p.ring(21, [3.3, 7.4], COPPER);
  p.ring(21, [-1, 3.3], "white_stained_glass");
}

/** Where a claw stands at a height: on the globe, then bent over the eye. */
function clawAt(turn: number, y: number): [number, number] {
  const r = y < 20 ? globe(y) : 11.6 - 0.2 * (y - 19) ** 1.9;
  return [Math.round(Math.sin(turn) * r), Math.round(Math.cos(turn) * r)];
}

/** Six claws close over the eye and carry the rods. */
function claws(p: Pen): void {
  for (let i = 0; i < 6; i += 1) {
    const turn = ((i * 60 + 30) * Math.PI) / 180;
    for (let y = 18; y <= 26; y += 1) {
      const [x, z] = clawAt(turn, y);
      const [nx, nz] = clawAt(turn, y + 1);
      const xs = [Math.min(x, nx), Math.max(x, nx)] as const;
      const zs = [Math.min(z, nz), Math.max(z, nz)] as const;
      // An elbow at every course, so the claw is one unbroken bar.
      p.fill(xs, [y, y], [z, z], COPPER);
      p.fill([nx, nx], [y, y], zs, COPPER);
      if (y === 26) p.put(nx, 27, nz, "waxed_lightning_rod[facing=up]");
    }
  }
}

/** Rings of black and white, so distances are easy to judge in a fight. */
function arenaFloor(p: Pen): void {
  const reach = globe(ARENA) - 1;
  p.columns(reach, (x, z, r) => {
    const band = Math.floor(r / 2.4) % 2 === 0;
    const spoke = Math.min(Math.abs(x), Math.abs(z)) === 0 && r > 5;
    p.put(
      x,
      5,
      z,
      spoke ? COPPER : band ? "polished_blackstone" : "smooth_quartz",
    );
  });
}

/** Four squat conductors: cover, and later the things the boss calls down. */
function conductors(p: Pen): void {
  for (const s of [-1, 1]) {
    for (const at of [
      [s * 9, 4],
      [s * 8, -6],
    ] as const) {
      p.turned(at, [ARENA, ARENA + 3], (r, y) => {
        if (y === ARENA) return r <= 1.5 ? "polished_blackstone" : null;
        if (y === ARENA + 3) return r < 0.5 ? SPARK : null;
        return r <= (y === ARENA + 2 ? 1.1 : 0.5) ? "smooth_quartz" : null;
      });
      p.spot("cover", at[0], ARENA, at[1]);
    }
  }
}

/** The heart: the vault between two horns, across the floor from the stair. */
function heart(p: Pen): void {
  p.fill([-3, 3], [ARENA, ARENA], [9, 11], "polished_blackstone");
  for (let x = -2; x <= 2; x += 1)
    p.put(x, ARENA, 8, "polished_blackstone_stairs[facing=south,half=bottom]");
  p.fill([-1, 1], [ARENA + 1, ARENA + 1], [10, 11], "amethyst_block");
  p.put(0, ARENA + 2, 10, "vault[facing=north]");
  for (const s of [-1, 1]) {
    p.fill([s * 3, s * 3], [ARENA + 1, ARENA + 5], [11, 11], COPPER);
    p.fill([s * 2, s * 2], [ARENA + 5, ARENA + 6], [11, 11], COPPER);
    p.put(s, ARENA + 6, 11, SPARK);
    p.put(s * 3, ARENA + 1, 9, SPARK);
  }
  p.put(0, ARENA + 6, 11, "waxed_copper_block");
}

/** The last quiet room: benches, water, and hooks for what you leave behind. */
function antechamber(p: Pen): void {
  for (const s of [-1, 1]) {
    const facing = s > 0 ? "east" : "west";
    for (const z of [0, 1, 2])
      p.put(s * 8, 0, z, `dark_oak_stairs[facing=${facing},half=bottom]`);
    p.put(s * 8, 0, 3, "barrel[facing=up]");
    p.put(s * 8, 1, 3, "lantern");
    p.put(s * 5, 0, -7, "polished_blackstone_wall");
    p.put(s * 5, 1, -7, "lantern");
  }
  p.put(-7, 0, -3, "water_cauldron[level=3]");
  p.put(7, 0, -3, "chest[facing=west]");
  p.put(4, 0, 7, "white_candle[candles=4,lit=true]");
  p.put(-4, 0, 7, "white_candle[candles=3,lit=true]");
}

/** The stair into the arena: from the back wall, rising toward the heart. */
function ascent(p: Pen): void {
  p.fill([-1, 1], [0, ARENA + 3], [-9, -3], p.air);
  for (let i = 0; i < 6; i += 1)
    for (let x = -1; x <= 1; x += 1) {
      p.put(x, i, -8 + i, "waxed_cut_copper_stairs[facing=south,half=bottom]");
      if (i > 0)
        p.fill([x, x], [0, i - 1], [-8 + i, -8 + i], "polished_blackstone");
    }
  // Guarded on three sides above; you step off at the front.
  for (let z = -10; z <= -3; z += 1)
    for (const x of [-2, 2]) {
      p.put(x, ARENA - 1, z, COPPER);
      p.put(x, ARENA, z, GRATE);
    }
  p.fill([-2, 2], [ARENA, ARENA + 1], [-10, -10], GRATE);
}

/** Where the last fight happens. The conductors name themselves. */
function fight(p: Pen): void {
  p.spot("rest", 0, 0, 3);
  p.spot("summit", 0, ARENA, 0);
  for (const s of [-1, 1])
    for (const [x, z] of [
      [10, 0],
      [5, 7],
      [5, -8],
    ] as const)
      p.spot("spark", s * x, ARENA, z);
}

/** The globe at the top: a last rest below, the arena inside. */
export const summit: Part = (ctx, dy = 0) => {
  const p = new Pen(ctx, dy);
  drum(p, 4, {
    floor: (x, z) =>
      (x + z) % 2 === 0 ? "dark_oak_planks" : "stripped_dark_oak_wood",
    ceiling: (x, z) => {
      if (Math.abs(x) % 4 !== 0) return "smooth_quartz";
      return Math.abs(z) === 4 ? SPARK : "stripped_dark_oak_wood";
    },
  });
  p.ring(5, [-1, DRUM], "polished_blackstone");
  dado(p, [3, 3], COPPER);
  p.ring(4, [DRUM, DRUM + 0.6], COPPER);
  shell(p);
  arenaFloor(p);
  conductors(p);
  heart(p);
  antechamber(p);
  ascent(p);
  fight(p);
  claws(p);
  porch(p);
  p.halo(23, 6);
  p.halo(20, 13);
};
