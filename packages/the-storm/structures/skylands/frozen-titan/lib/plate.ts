/** The titan's armour: dark steel in overlapping plates, trimmed with copper. */
import type { Forge, Limb, Point, Spot } from "./form.ts";

export const TRIM = "waxed_cut_copper";
export const ICE = "packed_ice";
export const DEEP_ICE = "blue_ice";
export const CLEAR = "light_blue_stained_glass";

/** Plates that flare like tiles: each one covers the top of the next. */
export function lames(
  base: readonly [number, number],
  flare: number,
  pitch: number,
): Limb["size"] {
  return (along) => {
    const s = (((along % pitch) + pitch) % pitch) / pitch;
    const grow = flare * (1 - s);
    return [base[0] + grow, base[1] + grow];
  };
}

/** Plain steel, in three tones. */
export function steel(f: Forge, at: Point): string {
  const tone = f.grain(at, 4, 11);
  if (tone > 0.62) return "polished_deepslate";
  return tone > 0.42 ? "deepslate_tiles" : "deepslate_bricks";
}

/** What lies on the steel: frost that is thicker low down and in the lee. */
function frost(f: Forge, at: Point, cold: number): string | null {
  const drift = f.grain(at, 7, 4);
  if (drift > 1 - cold * 0.5) return DEEP_ICE;
  return drift > 0.94 - cold * 0.5 ? ICE : null;
}

export type Look = {
  /** 0 is clean steel, 1 is all ice. */
  cold: number;
  /** Plate length along the limb; a copper edge runs along every plate. */
  pitch?: number;
  trim?: boolean;
};

/** The skin of a plated limb, over a core of ice. */
export function armour(f: Forge, look: Look): (spot: Spot) => string {
  const pitch = look.pitch ?? 6;
  return ({ at, along, length, edge }) => {
    const inside = along > 2 && along < length - 2;
    if (inside && edge < 0.66) return ICE;
    const ice = frost(f, at, look.cold);
    if (ice !== null) return ice;
    const s = ((along % pitch) + pitch) % pitch;
    return look.trim !== false && s < 1 ? TRIM : steel(f, at);
  };
}
