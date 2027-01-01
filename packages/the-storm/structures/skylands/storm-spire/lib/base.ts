import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { helix, porch } from "./helix.ts";
import {
  COPPER,
  drum,
  DRUM,
  GLASS,
  Pen,
  ROOM,
  SPARK,
  type Part,
} from "./pen.ts";
import { rods, strikes } from "./storm.ts";

/** Outer radius of the plinth: a flared foot that draws in to the drum. */
function footRadius(y: number): number {
  if (y < 0) return 18.6 + y * 0.35;
  if (y <= 12) return 15 + 3.6 * ((12 - y) / 12) ** 2;
  return DRUM + 4.4 * ((23 - y) / 11) ** 2;
}

/** Black stone at the foot gives way to ceramic in ragged tongues. */
function footStone(p: Pen): Material {
  return (x, y, z) => {
    const local = y - p.dy;
    const tongue = p.ctx.noise(x * 2, z * 2, { scale: 6, octaves: 2, salt: 5 });
    const stone = local < 1 + tongue * 11 ? p.dark : p.ceramic;
    return typeof stone === "string" ? stone : stone(x, y, z);
  };
}

function plinth(p: Pen): void {
  const stone = footStone(p);
  for (let y = -8; y <= 22; y += 1) p.ring(y, [-1, footRadius(y)], stone);
  for (const y of [13, 22])
    p.ring(y, [footRadius(y) - 1, footRadius(y)], COPPER);
}

/** Roots that hold the spire down. The storm has broken one of them. */
const ROOTS = [
  { angle: 52, height: 13 },
  { angle: 128, height: 17 },
  { angle: 180, height: 11 },
  { angle: 232, height: 15 },
  { angle: 308, height: 5 },
] as const;

/** How high a root stands at a distance from the axis. */
function rootTop(height: number, along: number): number {
  return height * Math.max(0, 1 - (along - 13) / 8.6) ** 1.35;
}

function roots(p: Pen): void {
  p.columns(22, (x, z, r) => {
    if (r < 13 || Math.max(Math.abs(x), Math.abs(z)) > 21) return;
    for (const { angle, height } of ROOTS) {
      const turn = (angle * Math.PI) / 180;
      const along = x * Math.sin(turn) + z * Math.cos(turn);
      const off = Math.abs(x * Math.cos(turn) - z * Math.sin(turn));
      if (along < 13 || along > 21.4 || off > 1.5) continue;
      const top = Math.floor(rootTop(height, along));
      p.fill([x, x], [-6, top], [z, z], p.dark);
      if (off <= 0.6) p.put(x, top + 1, z, "waxed_cut_copper_slab");
    }
  });
}

/** Free-standing catchers at three corners; the fourth is a stump. */
function pylon(p: Pen, at: readonly [number, number], height: number): void {
  p.turned(at, [-8, height], (r, y) => {
    if (y < 2) return r <= 2.3 ? p.dark : null;
    if (r < 0.5) return COPPER;
    const disc = y % 4 === 1;
    if (disc) return r <= 2.3 ? "smooth_quartz" : null;
    return r <= 1.1 ? p.ceramic : null;
  });
  const [x, z] = at;
  p.put(x, height + 1, z, "waxed_copper_block");
  p.put(x, height + 2, z, "waxed_lightning_rod[facing=up]");
  for (let y = 2; y <= height + 1; y += 4) p.glow(x - Math.sign(x), y, z + 2);
}

/** The way in: a tall passage through the foot, under the porthole. */
function entrance(p: Pen): void {
  p.fill([-4, 4], [-3, 6], [16, 20], p.ceramic);
  p.fill([-3, 3], [7, 7], [17, 20], "smooth_quartz");
  p.fill([-2, 2], [0, 4], [9, 20], p.air);
  p.fill([-2, 2], [-1, -1], [9, 20], "polished_blackstone");
  for (const x of [-3, 3]) {
    p.fill([x, x], [0, 5], [20, 20], COPPER);
    p.put(x, 4, 21, "waxed_lightning_rod[facing=south]");
    p.put(x, 3, 11, SPARK);
    p.put(x, 3, 17, SPARK);
  }
  p.fill([-3, 3], [5, 5], [20, 20], COPPER);
  for (const x of [-2, 2]) p.fill([x, x], [4, 4], [10, 20], COPPER);
}

/** The mark that every Skylands building carries, over the door. */
function porthole(p: Pen, y: number): void {
  p.columns(2.9, (u, v, r) => {
    if (r > 1.5) {
      p.fill([u, u], [y + v, y + v], [14, 16], p.ceramic);
      if (r <= 2.3) p.put(u, y + v, 17, "waxed_copper_block");
      return;
    }
    p.fill([u, u], [y + v, y + v], [13, 17], p.air);
    p.put(u, y + v, 14, GLASS);
  });
}

/** A floor of fused sand, cracked outward from the strike. */
function struckFloor(x: number, z: number, r: number): string {
  if (r < 3.3) return "amethyst_block";
  const crack = Math.abs(Math.sin(Math.atan2(x, z) * 3.5 + r * 0.35)) < 0.16;
  return crack ? "purple_stained_glass" : "smooth_basalt";
}

/** What the first bolt left: a tree of violet glass, root to ceiling. */
function fulgurite(p: Pen): void {
  p.fill([0, 0], [0, 5], [0, 0], SPARK);
  for (const [x, y, z] of [
    [1, 0, 0],
    [0, 0, 1],
    [-1, 0, 0],
    [0, 0, -1],
    [1, 1, 0],
    [-1, 1, 0],
    [0, 1, -1],
    [0, 2, 1],
    [0, 3, 1],
    [0, 3, 2],
    [0, 4, 2],
    [1, 3, 0],
    [1, 4, 0],
    [2, 4, 0],
    [2, 5, 0],
    [-1, 4, 0],
    [-1, 5, 0],
    [-2, 5, 0],
    [0, 4, -1],
    [0, 5, -1],
    [0, 5, 2],
  ] as const)
    p.put(x, y, z, y < 2 ? "amethyst_block" : GLASS);
}

/** Rods left by those who climbed, each in its own stand. */
function offerings(p: Pen): void {
  for (const [x, z] of [
    [-7, 3],
    [-7, 1],
    [-7, -1],
    [7, 3],
    [7, 1],
    [7, -1],
  ] as const) {
    const gone = x > 0 && z === 1;
    p.put(x, 0, z, "chiseled_polished_blackstone");
    p.put(
      x,
      1,
      z,
      gone
        ? "white_candle[candles=3,lit=true]"
        : "waxed_lightning_rod[facing=up]",
    );
  }
  for (const x of [-5, 5]) {
    p.put(x, 0, -6, "polished_blackstone_wall");
    p.put(x, 1, -6, "waxed_copper_lantern");
    p.put(x, 0, 6, "polished_blackstone_wall");
    p.put(x, 1, 6, "waxed_copper_lantern");
  }
}

function groundHall(p: Pen): void {
  p.columns(ROOM, (x, z, r) => {
    p.put(x, -1, z, struckFloor(x, z, r));
    p.fill([x, x], [0, 5], [z, z], p.air);
    const rib = Math.abs(Math.sin(Math.atan2(x, z) * 4)) < 0.3;
    p.put(x, 6, z, rib ? "polished_blackstone" : "calcite");
  });
  fulgurite(p);
  offerings(p);
  p.spot("start", 0, 0, 6);
  rods(p, [
    [-4, 4, 0],
    [4, -4, 0],
  ]);
  strikes(p, 4);
}

/** A great ball of copper that takes the charge, and its cable to ground. */
function groundingBall(p: Pen): void {
  p.turned([0, 0], [0, 13], (r, y) => {
    if (y === 0) return r <= 3.3 ? "polished_blackstone" : null;
    if (y === 1) return r <= 2.2 ? "smooth_quartz" : null;
    if (Math.hypot(r, y - 5) <= 3.4)
      return y === 5 ? COPPER : "waxed_copper_block";
    if (y > 8 && r <= 1.1) return y % 2 === 0 ? "smooth_quartz" : COPPER;
    return null;
  });
}

/** Switch cabinets along the walls: levers, lamps and one that burned out. */
function cabinets(p: Pen): void {
  for (const s of [-1, 1]) {
    for (const z of [-3, -1, 1, 3]) {
      const burnt = s > 0 && z === 1;
      p.fill(
        [s * 9, s * 9],
        [0, 3],
        [z, z],
        burnt ? "smooth_basalt" : "chiseled_quartz_block",
      );
      p.put(s * 9, 2, z, `waxed_copper_bulb[lit=${String(!burnt)}]`);
      const facing = s > 0 ? "west" : "east";
      p.put(s * 8, 1, z, `lever[face=wall,facing=${facing},powered=false]`);
      p.put(s * 9, 4, z, "smooth_quartz_slab[type=bottom]");
    }
  }
  p.put(5, 0, 6, "lectern[facing=north]");
  p.put(-5, 0, 6, "barrel[facing=up]");
  p.put(-5, 1, 6, "waxed_copper_lantern");
  p.put(5, 0, -6, "barrel[facing=up]");
  p.put(5, 1, -6, "waxed_copper_lantern");
}

/** The grounding room, where the climb proper starts. */
function groundingRoom(p: Pen): void {
  drum(p, 14, {
    floor: (x, z, r) =>
      r > 8.4 || r < 4.4 || Math.min(Math.abs(x), Math.abs(z)) === 0
        ? "waxed_cut_copper"
        : "quartz_bricks",
    ceiling: (_x, _z, r) =>
      Math.round(r) % 2 === 0 ? "smooth_quartz" : "waxed_exposed_cut_copper",
  });
  groundingBall(p);
  cabinets(p);
  p.fill([9, 10], [7, 11], [0, 0], GLASS);
  p.fill([-10, -9], [7, 11], [0, 0], GLASS);
  porch(p);
  rods(p, [
    [5, 2, 0],
    [-5, -2, 0],
  ]);
  strikes(p, 4);
}

/** The foot of the spire: two rooms, and the first half turn inside the wall. */
export const base: Part = (ctx, dy = 0) => {
  const p = new Pen(ctx, dy);
  plinth(p);
  roots(p);
  pylon(p, [18, -18], 31);
  pylon(p, [-18, -18], 21);
  pylon(p, [-18, 18], 13);
  pylon(p, [18, 18], 3);
  entrance(p);
  groundHall(p);
  helix(p, { side: -1, from: 0, rise: 8, shell: footStone(p) });
  groundingRoom(p.up(8));
  helix(p, { side: 1, from: 8, rise: 16 });
  porthole(p, 10);
  p.halo(6, 18);
  p.halo(15, 15);
  p.halo(21, 13);
};
