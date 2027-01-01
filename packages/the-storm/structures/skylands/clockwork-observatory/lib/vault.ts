/** The room under the floor: the sky laid in stone, and the vault. */
import { disc, EMPTY, offBeat, type Brush, type Cell } from "./paint.ts";
import { BULB, COPPER, CUT, DARK, HALL } from "./stuff.ts";
import { gear } from "./gear.ts";

const WIDE = 15;
/** Stars of the floor: bearing, distance. Lines join each to the next. */
const SIGNS: readonly (readonly (readonly [number, number])[])[] = [
  [
    [15, 7],
    [28, 10],
    [40, 8],
    [52, 12],
  ],
  [
    [75, 12],
    [88, 9],
    [102, 11],
    [96, 6],
  ],
  [
    [125, 8],
    [138, 12],
    [152, 9],
  ],
  [
    [205, 9],
    [218, 12],
    [232, 10],
    [224, 6],
  ],
  [
    [250, 12],
    [264, 8],
    [280, 11],
  ],
  [
    [305, 7],
    [318, 11],
    [333, 9],
    [345, 12],
  ],
];

const place = ([bearing, far]: readonly [number, number]) => {
  const a = (bearing * Math.PI) / 180;
  return [
    Math.round(Math.sin(a) * far),
    Math.round(Math.cos(a) * far),
  ] as const;
};

/** Height of the ceiling: a shallow bowl. */
const ceiling = (r: number) => Math.round(4 - Math.max(0, r - 6) ** 2 / 20);

function sky(b: Brush, { x, z, r, bearing }: Cell): string {
  if (Math.abs(r - 5.5) < 0.5 || Math.abs(r - 13.5) < 0.5) return CUT;
  if (r > 14 && offBeat(bearing, 10) < 2.4) return COPPER;
  return b.chance(x, 1, z) < 0.12 ? "blue_concrete" : "black_concrete";
}

function constellations(b: Brush): void {
  for (const sign of SIGNS)
    sign.forEach((star, i) => {
      const [x, z] = place(star);
      const next = sign[i + 1];
      if (next !== undefined) line(b, [x, z], place(next));
      b.put(x, -7, z, "sea_lantern");
    });
}

function line(
  b: Brush,
  from: readonly [number, number],
  to: readonly [number, number],
): void {
  const steps = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
  for (let i = 1; i < steps; i += 1)
    b.put(
      Math.round(from[0] + ((to[0] - from[0]) * i) / steps),
      -7,
      Math.round(from[1] + ((to[1] - from[1]) * i) / steps),
      "light_blue_terracotta",
    );
}

export function vault(b: Brush): void {
  b.paint(disc(WIDE, [-7, HALL - 1]), (c) => {
    if (c.r > WIDE) return null;
    if (c.y === -7) return sky(b, c);
    const top = ceiling(c.r);
    if (c.y < top) return EMPTY;
    return offBeat(c.bearing, 30) * c.r < 40 ? CUT : "blue_terracotta";
  });
  constellations(b);
  // Ribs down the wall, with a light at the foot of each.
  b.paint(disc(WIDE, [-6, 2]), (c) => {
    const rib = c.r > 13.8 && c.r <= WIDE && offBeat(c.bearing, 30, 15) < 2.6;
    if (!rib) return null;
    return c.y === -3 ? BULB : DARK;
  });
  b.paint({ x: [-4, 4], y: [-6, -6], z: [-13, -9] }, ({ x, z }) => {
    if (z === -9)
      return Math.abs(x) < 4
        ? "polished_deepslate_stairs[facing=north,half=bottom]"
        : null;
    return DARK;
  });
  gear(b, {
    at: [0, -2, -14],
    plane: "front",
    radius: 4,
    teeth: 12,
    spokes: 6,
  });
  b.paint({ x: [-6, 6], y: [-6, 4], z: [-15, -15] }, () => DARK);
  b.paint({ x: [-6, 6], y: [-6, -6], z: [-14, -14] }, () => DARK);
  for (const x of [-3, 3]) b.put(x, -5, -12, "soul_lantern");
  b.put(0, -5, -12, "vault[facing=south]");
}
