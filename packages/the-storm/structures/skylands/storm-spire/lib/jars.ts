import { catcher, slits } from "./gear.ts";
import { helix, porch } from "./helix.ts";
import {
  COPPER,
  dado,
  drum,
  GLASS,
  Pen,
  ROOM,
  skirt,
  SPARK,
  type Part,
} from "./pen.ts";
import { rods, strikes } from "./storm.ts";

/** White and black tiles: the cleanest room of the spire. */
function floor(x: number, z: number): string {
  const odd = (Math.floor(x / 2) + Math.floor(z / 2)) % 2 !== 0;
  return odd ? "smooth_quartz" : "polished_blackstone_bricks";
}
function ceiling(x: number, z: number): string {
  return Math.abs(x) % 4 === 0 || Math.abs(z) % 4 === 0
    ? "waxed_oxidized_cut_copper"
    : "quartz_bricks";
}

/** A jar of stored lightning, taller than the bridge beside it. */
function jar(p: Pen, at: readonly [number, number], top: number): void {
  p.turned(at, [0, top + 1], (r, y) => {
    if (r > 2.9) return null;
    if (y === 0) return "polished_blackstone";
    if (y >= top) return r <= (y === top ? 2.9 : 1.5) ? COPPER : null;
    if (r > 1.9) return GLASS;
    if (r < 0.5) return y < top - 2 ? SPARK : "amethyst_block";
    return y <= 2 ? "amethyst_block" : p.air;
  });
}

/** The flight up the right wall, from the back of the room to the front. */
function flight(p: Pen): void {
  for (let i = 0; i < 8; i += 1) {
    const z = -4 + i;
    for (const x of [6, 7, 8, 9]) {
      if (Math.hypot(x, z) > ROOM) continue;
      p.put(x, i, z, "waxed_cut_copper_stairs[facing=south,half=bottom]");
      if (i > 0) p.put(x, i - 1, z, "polished_blackstone");
    }
    // The open side: a string, and a rail two high on it.
    p.put(5, i, z, "polished_blackstone");
    p.fill([5, 5], [i + 1, Math.min(i + 2, 8)], [z, z], "iron_bars");
  }
}

/** Floor of the gallery and the bridge over the tiles to the back door. */
function onDeck(x: number, z: number): boolean {
  const span = z <= 6 && Math.abs(x) <= 1;
  return span || (z >= 4 && z <= 6 && x >= -1);
}
function bridge(p: Pen): void {
  p.columns(9.4, (x, z) => {
    if (!onDeck(x, z)) return;
    p.put(x, 7, z, Math.abs(x) === 1 ? COPPER : "smooth_quartz");
  });
  const rail = (x: number, z: number) => {
    p.put(x, 7, z, COPPER);
    p.put(x, 8, z, "iron_bars");
  };
  for (let z = -9; z <= 7; z += 1) rail(-2, z);
  for (let z = -9; z <= 3; z += 1) rail(2, z);
  for (let x = 3; x <= 4; x += 1) rail(x, 3);
  for (let x = -1; x <= 6; x += 1) rail(x, 7);
  for (const z of [-4, 4]) p.fill([-2, -2], [0, 6], [z, z], COPPER);
  p.put(0, 6, -2, "waxed_copper_lantern[hanging=true]");
  p.put(0, 6, 3, "waxed_copper_lantern[hanging=true]");
}

/** Somebody measured the jars, and kept count. */
function desk(p: Pen): void {
  p.put(3, 0, -7, "lectern[facing=south]");
  p.put(4, 0, -7, "chiseled_bookshelf[facing=south]");
  p.put(4, 1, -7, "waxed_copper_lantern");
  p.put(7, 0, -6, "barrel[facing=up]");
  p.put(5, 0, 7, "decorated_pot[facing=north]");
  p.put(7, 8, 6, "waxed_copper_lantern");
  // The dark corner under the gallery.
  p.put(6, 0, 6, "waxed_copper_bulb[lit=true]");
}

/** Leyden gallery: store the storm, then cross above it. */
export const jars: Part = (ctx, dy = 0) => {
  const p = new Pen(ctx, dy);
  drum(p, 14, { floor, ceiling });
  dado(p, [0, 0], "waxed_oxidized_cut_copper");
  dado(p, [13, 13], "waxed_oxidized_cut_copper");
  skirt(p, 5, 15.4);
  skirt(p, 11, 17.4);
  catcher(p, 1, { y: 9, reach: 18, rod: 9 });
  jar(p, [-6, 3], 11);
  jar(p, [-5, -4], 9);
  flight(p);
  bridge(p);
  desk(p);
  slits(
    p,
    [
      [-10, -2],
      [-10, 0],
      [-10, 2],
      [-9, -4],
      [-9, 4],
    ],
    [8, 10],
  );
  porch(p);
  rods(p, [
    [0, -6, 0],
    [3, 1, 0],
    [0, -4, 8],
    [3, 5, 8],
  ]);
  strikes(p, 3);
  for (const [x, z] of [
    [0, -7],
    [0, -1],
    [0, 2],
    [0, 5],
    [5, 5],
  ] as const)
    p.spot("strike", x, 8, z);
  helix(p, { side: -1, from: 8, rise: 8 });
  p.halo(14, 13);
  p.glow(0, 14, 17);
  p.halo(8, 13);
};
