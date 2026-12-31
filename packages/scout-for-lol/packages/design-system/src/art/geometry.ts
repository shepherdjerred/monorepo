/**
 * The drawing rules of the star chart, as pure functions. Angles are in turns:
 * 0 is twelve o'clock and 1 is once around, clockwise. Coordinates are rounded
 * the same way everywhere, so a server and a browser print the same path.
 */

export type Point = { readonly x: number; readonly y: number };

/** A circle's centre and radius. */
export type Orbit = Point & { readonly r: number };

/** Below this many turns an arc is a dot; this close to 1 it is a circle. */
const FULL_TURN = 0.9995;

export function round(value: number): string {
  // Adding zero turns -0 into 0.
  return String(Math.round(value * 10) / 10 + 0);
}

export function pointAt(orbit: Orbit, turn: number): Point {
  const angle = (turn - 0.25) * 2 * Math.PI;
  return {
    x: orbit.x + orbit.r * Math.cos(angle),
    y: orbit.y + orbit.r * Math.sin(angle),
  };
}

function at(point: Point): string {
  return `${round(point.x)} ${round(point.y)}`;
}

/**
 * Part of a value as a share of a whole, held between 0 and 1. A value that is
 * not a number is a caller's mistake and throws; a loss, such as LP dropped in
 * a competition, draws as nothing.
 */
export function share(value: number, total: number): number {
  if (Number.isNaN(value) || Number.isNaN(total)) {
    throw new RangeError("Scout art needs numbers, and was given NaN.");
  }
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, value / total));
}

/** An arc from one turn to a later one. A whole turn is a closed circle. */
export function arcPath(orbit: Orbit, from: number, to: number): string {
  const sweep = to - from;
  if (sweep <= 0) return "";
  const radius = round(orbit.r);
  if (sweep >= FULL_TURN) {
    const start = pointAt(orbit, from);
    const half = pointAt(orbit, from + 0.5);
    return `M${at(start)}A${radius} ${radius} 0 1 1 ${at(half)}A${radius} ${radius} 0 1 1 ${at(start)}Z`;
  }
  const large = sweep > 0.5 ? 1 : 0;
  return `M${at(pointAt(orbit, from))}A${radius} ${radius} 0 ${String(large)} 1 ${at(pointAt(orbit, to))}`;
}

/** Marks pointing inward from an orbit, one for each turn given. */
export function tickPath(
  orbit: Orbit,
  length: number,
  turns: readonly number[],
): string {
  const inner = { ...orbit, r: orbit.r - length };
  return turns
    .map((turn) => `M${at(pointAt(orbit, turn))}L${at(pointAt(inner, turn))}`)
    .join("");
}

export type StarPaths = {
  readonly lit: string;
  readonly shade: string;
};

/**
 * Four points of the compass star, each split into a lit and a shaded facet.
 * `offset` turns the set, so the short points sit between the long ones.
 */
export function starPoints(
  orbit: Orbit,
  waist: number,
  offset: number,
): StarPaths {
  const base = { ...orbit, r: waist };
  let lit = "";
  let shade = "";
  for (const quarter of [0, 0.25, 0.5, 0.75]) {
    const turn = quarter + offset;
    const tip = at(pointAt(orbit, turn));
    const facet = (side: number) =>
      `M${at(orbit)}L${at(pointAt(base, turn + side))}L${tip}Z`;
    lit += facet(-0.0625);
    shade += facet(0.0625);
  }
  return { lit, shade };
}

/** A repeatable source of numbers from 0 up to 1, chosen by a word. */
export function seededRandom(seed: string): () => number {
  let state = 2_166_136_261;
  for (const letter of seed) {
    state = Math.imul(state ^ (letter.codePointAt(0) ?? 0), 16_777_619);
  }
  return () => {
    state = Math.trunc(state + 0x6d_2b_79_f5);
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A soft line through points, passing between each pair. */
export function smoothPath(points: readonly Point[], closed: boolean): string {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined || points.length < 2) return "";
  const between = (a: Point, b: Point): Point => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  const start = closed ? between(last, first) : first;
  let path = `M${at(start)}`;
  for (const [index, point] of points.entries()) {
    const next = points[index + 1] ?? (closed ? first : undefined);
    path +=
      next === undefined
        ? `L${at(point)}`
        : `Q${at(point)} ${at(between(point, next))}`;
  }
  return closed ? `${path}Z` : path;
}
