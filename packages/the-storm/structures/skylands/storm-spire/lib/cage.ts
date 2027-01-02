import { helix, porch } from "./helix.ts";
import {
  COPPER,
  drum,
  GRATE,
  Pen,
  ROOM,
  skirt,
  SPARK,
  type Part,
} from "./pen.ts";
import { rods, strikes } from "./storm.ts";

/** Grates with the void under them, and plates to step on between. */
function floor(x: number, z: number, r: number): string {
  if (r > 8.4 || r < 3.4) return "polished_blackstone";
  if (x % 3 === 0 && z % 3 === 0) return "waxed_chiseled_copper";
  return Math.abs(x) === Math.abs(z) ? "polished_blackstone" : GRATE;
}
function ceiling(x: number, z: number, r: number): string {
  if (r < 2.6) return "waxed_copper_block";
  return Math.abs(Math.abs(x) - Math.abs(z)) <= 1 ? COPPER : "calcite";
}

/** Between eight pillars the wall is only lattice: sky shows through. */
function lattice(p: Pen): void {
  p.columns(10.6, (x, z, r) => {
    if (r <= ROOM) return;
    const a = Math.min(Math.abs(x), Math.abs(z));
    const pillar = a >= 3 && a <= 5;
    if (!pillar) p.fill([x, x], [1, 8], [z, z], GRATE);
  });
}

/** Two copper spheres, and the arc frozen between them. */
function arc(p: Pen): void {
  for (const centre of [3, 11])
    p.turned([0, 0], [centre - 2, centre + 2], (r, y) =>
      Math.hypot(r, y - centre) <= 2.3 ? "waxed_copper_block" : null,
    );
  p.fill([-1, 1], [0, 0], [-1, 1], "polished_blackstone");
  p.fill([0, 0], [13, 13], [0, 0], COPPER);
  for (const [x, y, z] of [
    [0, 5, 0],
    [1, 5, 0],
    [1, 6, 0],
    [1, 6, 1],
    [0, 6, 1],
    [0, 7, 1],
    [-1, 7, 1],
    [-1, 7, 0],
    [-1, 8, 0],
    [0, 8, 0],
  ] as const)
    p.put(x, y, z, SPARK);
}

/** Someone slept here between two storms, and did not wake for the third. */
function climber(p: Pen): void {
  p.put(-6, 0, 4, "gray_bed[part=head,facing=west]");
  p.put(-5, 0, 4, "gray_bed[part=foot,facing=west]");
  p.put(-7, 0, 3, "barrel[facing=up]");
  p.put(-7, 1, 3, "lantern");
  p.put(-5, 0, 6, "skeleton_skull[rotation=6]");
  p.put(6, 0, -5, "chest[facing=west]");
}

/** Low insulators: cover, and the stations of a later puzzle. */
function stubs(p: Pen): void {
  for (const [x, z] of [
    [6, 2],
    [-6, -3],
    [3, -6],
    [4, 6],
  ] as const) {
    p.put(x, 0, z, "smooth_quartz");
    p.put(x, 1, z, "quartz_pillar[axis=y]");
    p.put(x, 2, z, "waxed_copper_bulb[lit=true]");
  }
}

/** Storm cage: an open floor in the weather, behind lattice. */
export const cage: Part = (ctx, dy = 0) => {
  const p = new Pen(ctx, dy);
  drum(p, 14, { floor, ceiling });
  lattice(p);
  skirt(p, 10, 18.6);
  arc(p);
  climber(p);
  stubs(p);
  porch(p);
  rods(p, [
    [4, -2, 0],
    [-4, 1, 0],
  ]);
  strikes(p, 3);
  helix(p, { side: -1, from: 0, rise: 16 });
  p.halo(13, 14);
  p.glow(0, 14, 17);
  p.halo(4, 13);
};
