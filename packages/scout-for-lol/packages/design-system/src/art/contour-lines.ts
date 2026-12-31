import { smoothPath, type Point } from "./geometry.ts";

/** A rise in the land. `spread` is how wide it is, in drawing units. */
export type Peak = Point & {
  readonly height: number;
  readonly spread: number;
};

export type Frame = { readonly width: number; readonly height: number };

/** The size of a sampling square. Lines are smoothed, so it can be coarse. */
const CELL = 14;

/** Points closer than this make a kink rather than a curve. */
const CLOSEST = 7;

/** Height of the land at a point, with a little unevenness everywhere. */
export function landHeight(peaks: readonly Peak[], x: number, y: number) {
  let height =
    0.05 * Math.sin(x / 47 + y / 61) + 0.04 * Math.cos(x / 83 - y / 37);
  for (const peak of peaks) {
    const dx = (x - peak.x) / peak.spread;
    const dy = (y - peak.y) / (peak.spread * 0.85);
    height += peak.height * Math.exp(-(dx * dx + dy * dy));
  }
  return height;
}

type Crossing = { readonly point: Point; readonly links: string[] };

type Corner = Point & { readonly height: number };

function crossingOn(a: Corner, b: Corner, level: number): Point | undefined {
  if (a.height < level === b.height < level) return undefined;
  const t = (level - a.height) / (b.height - a.height);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

type Edge = { readonly key: string; readonly a: Corner; readonly b: Corner };

/** The sides of every sampling square, named so that neighbours share one. */
function squaresOf(rows: readonly (readonly Corner[])[]): readonly Edge[][] {
  return rows.flatMap((row, j) =>
    row.flatMap((topLeft, i) => {
      const topRight = row[i + 1];
      const bottomLeft = rows[j + 1]?.[i];
      const bottomRight = rows[j + 1]?.[i + 1];
      if (
        topRight === undefined ||
        bottomLeft === undefined ||
        bottomRight === undefined
      ) {
        return [];
      }
      const across = (y: number) => `h${String(i)},${String(y)}`;
      const down = (x: number) => `v${String(x)},${String(j)}`;
      return [
        [
          { key: across(j), a: topLeft, b: topRight },
          { key: down(i + 1), a: topRight, b: bottomRight },
          { key: across(j + 1), a: bottomLeft, b: bottomRight },
          { key: down(i), a: topLeft, b: bottomLeft },
        ],
      ];
    }),
  );
}

/** The land as sampling squares, ready to be cut at any level. */
export type Land = readonly (readonly Edge[])[];

/** Samples the land once, on a grid a little larger than the frame. */
export function sampleLand(peaks: readonly Peak[], frame: Frame): Land {
  const rows: Corner[][] = [];
  for (let y = -CELL; y <= frame.height + CELL; y += CELL) {
    const row: Corner[] = [];
    for (let x = -CELL; x <= frame.width + CELL; x += CELL) {
      row.push({ x, y, height: landHeight(peaks, x, y) });
    }
    rows.push(row);
  }
  return squaresOf(rows);
}

type Found = { readonly key: string; readonly point: Point };

/** Finds where a level crosses each square, and which crossings join up. */
function findCrossings(land: Land, level: number): Map<string, Crossing> {
  const crossings = new Map<string, Crossing>();
  const link = (from: Found, to: Found) => {
    const crossing = crossings.get(from.key) ?? {
      point: from.point,
      links: [],
    };
    crossing.links.push(to.key);
    crossings.set(from.key, crossing);
  };
  for (const edges of land) {
    const [one, two, three, four] = edges.flatMap(({ key, a, b }) => {
      const point = crossingOn(a, b, level);
      return point === undefined ? [] : [{ key, point }];
    });
    if (one !== undefined && two !== undefined) {
      link(one, two);
      link(two, one);
    }
    if (three !== undefined && four !== undefined) {
      link(three, four);
      link(four, three);
    }
  }
  return crossings;
}

/** Follows crossings from one end, or around a loop, until none are left. */
function follow(
  crossings: ReadonlyMap<string, Crossing>,
  start: string,
  visited: Set<string>,
): Point[] {
  const points: Point[] = [];
  let key: string | undefined = start;
  while (key !== undefined) {
    const crossing = crossings.get(key);
    if (crossing === undefined) break;
    visited.add(key);
    points.push(crossing.point);
    key = crossing.links.find((link) => !visited.has(link));
  }
  return points;
}

/** Drops points that crowd the one before, keeping the last of an open line. */
function thin(points: readonly Point[], closed: boolean): readonly Point[] {
  const kept: Point[] = [];
  for (const [index, point] of points.entries()) {
    const before = kept.at(-1);
    const end = !closed && index === points.length - 1;
    const far =
      before === undefined ||
      Math.hypot(point.x - before.x, point.y - before.y) >= CLOSEST;
    if (far || end) kept.push(point);
  }
  // A loop of a few points is a speck on the very top of a rise.
  return closed && kept.length < 7 ? [] : kept;
}

/** One level of the land as a single path, its lines joined and smoothed. */
export function contourPath(land: Land, level: number): string {
  const crossings = findCrossings(land, level);
  const visited = new Set<string>();
  let path = "";
  for (const [key, crossing] of crossings) {
    if (crossing.links.length === 1 && !visited.has(key)) {
      path += smoothPath(thin(follow(crossings, key, visited), false), false);
    }
  }
  for (const key of crossings.keys()) {
    if (!visited.has(key)) {
      path += smoothPath(thin(follow(crossings, key, visited), true), true);
    }
  }
  return path;
}
