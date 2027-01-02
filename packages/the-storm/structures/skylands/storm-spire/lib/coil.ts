import { catcher, slits } from "./gear.ts";
import { helix, porch } from "./helix.ts";
import {
  COPPER,
  dado,
  drum,
  DRUM,
  Pen,
  skirt,
  SPARK,
  type Part,
} from "./pen.ts";
import { rods, strikes } from "./storm.ts";

/** Copper tracks in black stone, like the plates of a great switch. */
function floor(x: number, z: number, r: number): string {
  if (Math.round(r) % 3 === 0) return COPPER;
  return (x + z) % 2 === 0 ? "polished_basalt" : "polished_blackstone";
}
function ceiling(_x: number, _z: number, r: number): string {
  return r > 7.5 || r < 3 ? "waxed_copper_block" : "smooth_basalt";
}

/** The winding: four fat rings on a lit core. You walk round under them. */
function winding(p: Pen): void {
  p.turned([0, 0], [0, 13], (r, y) => {
    if (r <= 1.5) return y % 3 === 1 ? SPARK : "waxed_copper_block";
    const ring = y > 2 && y % 3 === 0;
    return ring && r > 2.6 && r <= 4.3 ? "waxed_copper_block" : null;
  });
  // Spokes hold each ring; they turn from ring to ring.
  for (let y = 3; y <= 12; y += 3)
    for (const d of [-2, 2]) {
      const along = y % 2 === 0;
      p.put(along ? d : 0, y, along ? 0 : d, "polished_blackstone");
    }
}

/** The winder's bench, with the reel the last length came from. */
function bench(p: Pen): void {
  p.put(7, 0, 4, "crafting_table");
  p.put(7, 0, 3, "stonecutter[facing=west]");
  p.put(6, 0, 5, "barrel[facing=up]");
  p.put(6, 1, 5, "lantern");
  for (const y of [0, 2]) p.fill([-8, -7], [y, y], [2, 3], "dark_oak_planks");
  p.fill([-8, -7], [1, 1], [2, 3], "waxed_copper_block");
  p.put(-7, 0, -4, "waxed_copper_chain[axis=x]");
}

/** Winding room: copper bands outside, one fat coil inside. */
export const coil: Part = (ctx, dy = 0) => {
  const p = new Pen(ctx, dy);
  drum(p, 14, { floor, ceiling });
  for (const y of [5, 7, 9]) p.ring(y, [DRUM, DRUM + 1.1], COPPER);
  dado(p, [0, 2], "polished_blackstone_bricks");
  dado(p, [12, 13], "waxed_copper_block");
  skirt(p, 11, 17.4);
  catcher(p, -1, { y: 8, reach: 20, rod: 6 });
  winding(p);
  bench(p);
  slits(
    p,
    [
      [-8, 6],
      [8, 6],
      [-8, -6],
      [8, -6],
    ],
    [6, 10],
  );
  porch(p);
  rods(p, [
    [5, -3, 0],
    [-5, 4, 0],
  ]);
  strikes(p, 3);
  helix(p, { side: 1, from: 0, rise: 16 });
  p.halo(14, 13);
  p.glow(0, 14, 17);
  p.halo(4, 13);
};
