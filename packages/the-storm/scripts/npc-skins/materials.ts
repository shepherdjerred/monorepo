/**
 * Fabrics, leathers and metals as paints. Each shades itself: light from above
 * and the front, cooler shadows, and a fixed per-pixel grain, so a garment
 * reads as cloth or steel instead of a flat fill.
 */
import type { At, Paint, Rgb } from "./canvas.ts";

export function hex(value: string): Rgb {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

const SHADOW: Rgb = [18, 16, 38];
const LIGHT: Rgb = [255, 244, 214];

/** Negative amounts shade towards a cool dark, positive towards warm light. */
export function shade(color: Rgb, amount: number): Rgb {
  return amount < 0
    ? mix(color, SHADOW, Math.min(1, -amount))
    : mix(color, LIGHT, Math.min(1, amount));
}

const PART_SALT = { head: 1, body: 2, armR: 3, armL: 4, legR: 5, legL: 6 };

/** A repeatable value in 0..1 for a pixel. */
function grain(at: At, salt = 0, cellX = 1, cellY = 1): number {
  const x = Math.floor(at.ring / cellX);
  const y = Math.floor(at.y / cellY);
  let n =
    (x * 374_761_393 +
      y * 668_265_263 +
      (PART_SALT[at.part] * 31 + salt) * 974_711) >>>
    0;
  n = Math.imul(n ^ (n >>> 13), 1_274_126_177);
  return ((n ^ (n >>> 16)) >>> 0) / 4_294_967_295;
}

/** How much light reaches a pixel, before the material's own texture. */
function light(at: At): number {
  if (at.face === "top") {
    return 0.1;
  }
  if (at.face === "bottom") {
    return -0.3;
  }
  const facing = at.face === "front" ? 0.02 : at.face === "back" ? -0.06 : -0.1;
  return facing + 0.06 - (at.y / at.h) * 0.16;
}

export function cloth(color: Rgb, folds = 0.07): Paint {
  return (at) => {
    const fold = [0, 1, 0.3, -1, -0.4][(at.ring + (at.y > 6 ? 1 : 0)) % 5] ?? 0;
    return shade(color, light(at) + fold * folds + (grain(at) - 0.5) * 0.08);
  };
}

export function leather(color: Rgb): Paint {
  return (at) =>
    shade(
      color,
      light(at) +
        (grain(at, 3, 2, 2) - 0.5) * 0.16 +
        (grain(at, 9) > 0.88 ? 0.12 : 0),
    );
}

export function knit(color: Rgb): Paint {
  return (at) =>
    shade(color, light(at) + ((at.ring + (at.y % 2)) % 2 === 0 ? 0.07 : -0.09));
}

export function strands(color: Rgb): Paint {
  return (at) =>
    shade(
      color,
      light(at) +
        (grain(at, 5, 1, 4) - 0.5) * 0.34 +
        (grain(at, 6) - 0.5) * 0.08,
    );
}

export function fur(color: Rgb): Paint {
  return (at) => shade(color, light(at) + (grain(at, 7) - 0.5) * 0.36);
}

export function stripes(a: Rgb, b: Rgb, width = 1, across = false): Paint {
  return (at) => {
    const n = Math.floor((across ? at.y : at.ring) / width) % 2;
    return shade(n === 0 ? a : b, light(at) + (grain(at) - 0.5) * 0.06);
  };
}

export function plaid(a: Rgb, b: Rgb, line: Rgb): Paint {
  return (at) => {
    const v = at.ring % 4;
    const h = at.y % 4;
    const color =
      v === 3 && h === 3
        ? shade(line, 0.15)
        : v === 3 || h === 3
          ? mix(a, line, 0.6)
          : v < 2 === h < 2
            ? a
            : mix(a, b, 0.6);
    return shade(color, light(at));
  };
}

export function mail(color: Rgb): Paint {
  return (at) =>
    shade(
      color,
      light(at) +
        ((at.ring + at.y) % 2 === 0 ? 0.14 : -0.34) +
        (grain(at) - 0.5) * 0.08,
    );
}

export function plate(color: Rgb): Paint {
  return (at) => {
    const edge = at.x === 0 || at.x === at.w - 1;
    const shine = at.x === 1 || at.x === 2 ? 0.22 : 0;
    return shade(
      color,
      light(at) * 1.4 + shine + (edge ? -0.14 : 0) + (grain(at) - 0.5) * 0.05,
    );
  };
}

/** `over` on some 2x3 cells of `base`: mended cloth. */
export function patched(base: Paint, over: Paint, share = 0.18): Paint {
  return (at) => (grain(at, 21, 2, 3) < share ? over(at) : base(at));
}

/** Darkens towards the bottom from row `from`: soaked or scorched. */
export function soaked(base: Paint, from: number, depth = 0.4): Paint {
  return (at) => {
    const color = base(at);
    if (color === undefined || at.y < from) {
      return color;
    }
    const ragged = at.y === from && grain(at, 11) < 0.5;
    return ragged ? color : shade(color, -depth);
  };
}

/** A hem or cuff: row `row` takes the trim colour. */
export function trimmed(base: Paint, trim: Rgb, row: number): Paint {
  return (at) => (at.y === row ? shade(trim, light(at)) : base(at));
}
