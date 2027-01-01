/** What the titan carries: a shield, a halberd head and a greatsword blade. */
import { cells, type Forge } from "./form.ts";
import { DEEP_ICE, ICE, steel, TRIM } from "./plate.ts";

const RIM = "waxed_oxidized_cut_copper";
/** Ground steel: pale, but nothing that a player would want to mine. */
const EDGE = "polished_diorite";

/** Half width of the shield at a height: straight sides, then a point. */
function shieldHalf(y: number): number {
  const s = (y + 9) / 28;
  return s > 0.62 ? 6.4 : 6.4 * Math.sqrt(s / 0.62);
}

/** A long shield, bowed forward in the middle, with its centre at x. */
export function longShield(f: Forge, x: number): void {
  cells([-7, 7], [-9, 19], [0, 0], ([u, y]) => {
    const d = Math.abs(u);
    const half = shieldHalf(y);
    if (d > half) return;
    const z = d > 4 ? 14 : 15;
    const rim = y === 19 || d > half - 1.2;
    const cross = u === 0 || y === 9;
    const face = cross ? TRIM : steel(f, [u, y, 0]);
    f.set([x + u, y, z], rim ? RIM : face);
    f.set([x + u, y, z - 1], rim ? RIM : "polished_blackstone");
  });
}

/** The head of a halberd on a shaft at (x, z): an axe blade and a back spike. */
export function axeHead(f: Forge, x: number, z: number): void {
  cells([-4, 7], [34, 46], [0, 0], ([d, y]) => {
    const s = Math.abs(y - 40);
    const blade = Math.round(7 - s * s * 0.1);
    if (d > 0 && d <= blade)
      f.set([x + d, y, z], d >= blade - 1 ? EDGE : steel(f, [x + d, y, z]));
    if (d < 0 && -d <= 4 - s * 1.5) f.set([x + d, y, z], EDGE);
  });
}

/** A blade of old ice with steel edges, and one notch. */
export function greatBlade(f: Forge, x: number, z: number): void {
  cells([-2, 2], [17, 54], [0, 0], ([d, y]) => {
    const half = y > 50 ? (54 - y) / 2 : 2;
    const notch = d === 2 && y > 31 && y < 35;
    if (notch || Math.abs(d) > half) return;
    const core = f.grain([d, y, 0], 5, 2) > 0.6 ? DEEP_ICE : ICE;
    f.set([x + d, y, z], Math.abs(d) === 2 ? EDGE : core);
  });
}
