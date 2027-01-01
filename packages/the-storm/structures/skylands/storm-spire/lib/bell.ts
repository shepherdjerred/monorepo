import { catcher } from "./gear.ts";
import { helix, porch } from "./helix.ts";
import {
  COPPER,
  dado,
  drum,
  DRUM,
  GRATE,
  Pen,
  skirt,
  type Part,
} from "./pen.ts";
import { rods, strikes } from "./storm.ts";

/** Boards, worn pale on the round that the ringers walked. */
function floor(x: number, _z: number, r: number): string {
  if (r > 8.5) return "stripped_dark_oak_wood";
  if (r > 5 && r < 7) return "stripped_spruce_wood";
  return x % 4 === 0 ? "spruce_planks" : "dark_oak_planks";
}
/** Heavy beams that carry the bell. */
function ceiling(x: number, z: number): string {
  return Math.min(Math.abs(x), Math.abs(z)) <= 1 || Math.abs(x) % 5 === 0
    ? "stripped_dark_oak_wood"
    : "dark_oak_planks";
}

const PROFILE = [4.3, 3.6, 3.2, 3.1, 3, 2.8, 2.4, 1.5];

/** The thunder bell: eight high, hollow, and you can stand under it. */
function thunderBell(p: Pen): void {
  p.turned([0, 0], [4, 11], (r, y) => {
    const outer = PROFILE[y - 4] ?? 0;
    if (r > outer) return null;
    const shell = r > outer - 1.5 || y >= 10;
    if (!shell) return null;
    return y === 5 ? COPPER : "waxed_exposed_copper";
  });
  p.fill([0, 0], [12, 13], [0, 0], "polished_blackstone");
  p.fill([0, 0], [6, 9], [0, 0], "iron_chain");
  p.fill([0, 0], [4, 5], [0, 0], "polished_blackstone");
  p.put(0, 3, 0, "polished_blackstone");
  // The hammer beam that the storm swings.
  p.fill([5, 8], [6, 6], [0, 0], "stripped_dark_oak_wood");
  p.fill([8, 8], [0, 5], [0, 0], "stripped_dark_oak_wood");
  p.fill([5, 5], [5, 7], [-1, 1], "polished_blackstone");
}

/** Louvres let the sound out on four sides, high up. */
function louvres(p: Pen): void {
  for (const s of [-1, 1]) {
    for (const u of [-3, -1, 1, 3]) {
      p.fill([s * 10, s * 10], [7, 9], [u, u], GRATE);
      if (s < 0) p.fill([u, u], [7, 9], [s * 10, s * 10], GRATE);
    }
  }
}

/** The ringer's corner: a bed stuffed with wool against the noise. */
function ringer(p: Pen): void {
  p.put(-6, 0, -5, "white_bed[part=head,facing=west]");
  p.put(-5, 0, -5, "white_bed[part=foot,facing=west]");
  p.put(-7, 0, -4, "light_gray_wool");
  p.put(-6, 0, -6, "light_gray_wool");
  p.put(-8, 0, -3, "barrel[facing=up]");
  p.put(-8, 1, -3, "lantern");
  p.put(-7, 0, 4, "note_block");
  p.put(-7, 0, 3, "note_block");
  p.put(-7, 1, 4, "lantern");
  p.put(6, 0, 5, "dark_oak_stairs[facing=east,half=bottom]");
  p.put(7, 0, -5, "barrel[facing=up]");
  p.put(7, 1, -5, "lantern");
  p.put(6, 0, 6, "barrel[facing=up]");
  p.put(6, 1, 6, "lantern");
}

/** Bell room: the thunder is rung here. */
export const bell: Part = (ctx, dy = 0) => {
  const p = new Pen(ctx, dy);
  drum(p, 14, { floor, ceiling });
  dado(p, [0, 3], "stripped_dark_oak_wood");
  dado(p, [12, 13], "dark_oak_planks");
  louvres(p);
  skirt(p, 11, 17.4);
  p.ring(5, [DRUM, 12.4], "dark_oak_planks");
  catcher(p, -1, { y: 9, reach: 16, rod: 4 });
  thunderBell(p);
  for (const a of [-4, 4])
    for (const b of [-5, 5]) p.put(a, 13, b, "lantern[hanging=true]");
  ringer(p);
  porch(p);
  rods(p, [
    [5, 3, 0],
    [-6, -1, 0],
  ]);
  strikes(p, 4);
  helix(p, { side: 1, from: 0, rise: 16 });
  p.halo(14, 13);
  p.glow(0, 14, 17);
  p.halo(6, 12);
};
