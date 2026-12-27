import type { ServerHealthSamplePoint } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";

export const MAX_PLOTTED_HEALTH_POINTS = 240;

type SeriesValueGetter = (point: ServerHealthSamplePoint) => number;

function collectBucketExtrema(
  points: readonly ServerHealthSamplePoint[],
  range: readonly [number, number],
  getters: readonly SeriesValueGetter[],
  selectedIndices: Set<number>,
): void {
  const [start, end] = range;
  const firstPoint = points[start];
  if (firstPoint === undefined) {
    return;
  }
  if (getters.length === 0) {
    selectedIndices.add(start);
    return;
  }
  for (const getValue of getters) {
    let minIdx = start;
    let maxIdx = start;
    let minVal = getValue(firstPoint);
    let maxVal = minVal;

    for (let idx = start + 1; idx < end; idx += 1) {
      const point = points[idx];
      if (point === undefined) {
        continue;
      }
      const value = getValue(point);
      if (value < minVal) {
        minVal = value;
        minIdx = idx;
      }
      if (value > maxVal) {
        maxVal = value;
        maxIdx = idx;
      }
    }

    selectedIndices.add(minIdx);
    selectedIndices.add(maxIdx);
  }
}

/**
 * Downsample a chronologically ordered health series to at most `maxPoints`
 * while preserving the first point, the latest point, and per-bucket extrema
 * across all plotted series.
 */
export function downsampleHealthPoints(
  points: readonly ServerHealthSamplePoint[],
  getters: readonly SeriesValueGetter[],
  maxPoints = MAX_PLOTTED_HEALTH_POINTS,
): readonly ServerHealthSamplePoint[] {
  if (points.length <= maxPoints || maxPoints < 4) {
    return points;
  }

  const lastIndex = points.length - 1;
  const interiorCount = lastIndex - 1;
  const interiorBudget = maxPoints - 2;
  const extremaPerBucket = Math.max(1, getters.length * 2);
  const bucketCount = Math.max(
    1,
    Math.floor(interiorBudget / extremaPerBucket),
  );
  const selectedIndices = new Set<number>([0, lastIndex]);

  for (let bucket = 0; bucket < bucketCount; bucket += 1) {
    const start = 1 + Math.floor((bucket * interiorCount) / bucketCount);
    const end = Math.min(
      lastIndex,
      1 + Math.floor(((bucket + 1) * interiorCount) / bucketCount),
    );
    if (start < end) {
      collectBucketExtrema(points, [start, end], getters, selectedIndices);
    }
  }

  const out: ServerHealthSamplePoint[] = [];
  for (const idx of [...selectedIndices].sort((a, b) => a - b)) {
    const point = points[idx];
    if (point !== undefined) {
      out.push(point);
    }
  }
  return out;
}

/**
 * Map each point's `capturedAt` timestamp proportionally onto `[plotLeft, plotLeft + plotWidth]`.
 * Falls back to the horizontal midpoint when all timestamps are identical or invalid.
 */
export function computeTimeScaledX(
  points: readonly ServerHealthSamplePoint[],
  plotLeft: number,
  plotWidth: number,
): readonly number[] {
  if (points.length === 0) {
    return [];
  }
  const centerX = plotLeft + plotWidth / 2;
  if (points.length === 1) {
    return [centerX];
  }

  const timestamps = points.map((point) => Date.parse(point.capturedAt));
  const firstTs = timestamps[0] ?? Number.NaN;
  const lastTs = timestamps.at(-1) ?? Number.NaN;
  const spanMs = lastTs - firstTs;

  if (!Number.isFinite(spanMs) || spanMs <= 0) {
    return points.map(() => centerX);
  }

  return timestamps.map((ts) => {
    if (!Number.isFinite(ts)) {
      return centerX;
    }
    const ratio = Math.min(1, Math.max(0, (ts - firstTs) / spanMs));
    return plotLeft + ratio * plotWidth;
  });
}

/**
 * Pick up to three axis tick indices: start, time-midpoint-closest, and end.
 */
export function pickTimeTickIndices(
  xCoords: readonly number[],
  plotLeft: number,
  plotWidth: number,
): readonly number[] {
  const n = xCoords.length;
  if (n === 0) {
    return [];
  }
  if (n === 1) {
    return [0];
  }
  if (n === 2) {
    return [0, 1];
  }
  const midX = plotLeft + plotWidth / 2;
  let midIdx = 1;
  let bestDist = Math.abs((xCoords[1] ?? midX) - midX);
  for (let i = 2; i < n - 1; i += 1) {
    const dist = Math.abs((xCoords[i] ?? midX) - midX);
    if (dist < bestDist) {
      bestDist = dist;
      midIdx = i;
    }
  }
  return [0, midIdx, n - 1];
}

/**
 * Find the index whose x-coordinate is closest to `targetX` (midpoint boundaries).
 */
export function findNearestXIndex(
  xCoords: readonly number[],
  targetX: number,
): number {
  if (xCoords.length <= 1) {
    return 0;
  }
  let low = 0;
  let high = xCoords.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((xCoords[middle] ?? targetX) < targetX) low = middle + 1;
    else high = middle;
  }
  const previous = xCoords[low - 1];
  const current = xCoords[low];
  return previous !== undefined &&
    current !== undefined &&
    targetX - previous <= current - targetX
    ? low - 1
    : low;
}

export function sampleHighlights(points: readonly ServerHealthSamplePoint[]) {
  const first = points[0];
  if (first === undefined) return null;
  let lowTps = first;
  let peakPlayers = first;
  let peakEntities = first;
  for (const point of points) {
    if (point.tps1m <= lowTps.tps1m) lowTps = point;
    if (point.onlinePlayers >= peakPlayers.onlinePlayers) peakPlayers = point;
    if (point.entities >= peakEntities.entities) peakEntities = point;
  }
  return { lowTps, peakPlayers, peakEntities };
}

export function buildSeriesCoords(
  points: readonly ServerHealthSamplePoint[],
  xCoords: readonly number[],
  getValue: (point: ServerHealthSamplePoint) => number,
  frame: {
    readonly min: number;
    readonly max: number;
    readonly x: number;
    readonly y: number;
    readonly height: number;
  },
): readonly { readonly x: number; readonly y: number }[] {
  const span = Math.max(0.001, frame.max - frame.min);
  return points.map((point, index) => ({
    x: xCoords[index] ?? frame.x,
    y:
      frame.y +
      frame.height *
        (1 - Math.min(1, Math.max(0, (getValue(point) - frame.min) / span))),
  }));
}

/** Straight segments, or a step that holds the previous value until the next sample. */
export function healthSeriesPolyline(
  coords: readonly { readonly x: number; readonly y: number }[],
  step: boolean,
): string {
  const first = coords[0];
  if (first === undefined) {
    return "";
  }
  if (!step || coords.length < 2) {
    return coords
      .map((coord) => `${coord.x.toFixed(1)},${coord.y.toFixed(1)}`)
      .join(" ");
  }
  const parts = [`${first.x.toFixed(1)},${first.y.toFixed(1)}`];
  for (let index = 1; index < coords.length; index += 1) {
    const previous = coords[index - 1];
    const current = coords[index];
    if (previous === undefined || current === undefined) continue;
    parts.push(`${current.x.toFixed(1)},${previous.y.toFixed(1)}`);
    parts.push(`${current.x.toFixed(1)},${current.y.toFixed(1)}`);
  }
  return parts.join(" ");
}
