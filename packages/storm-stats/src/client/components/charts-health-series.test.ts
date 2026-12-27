import { describe, expect, test } from "vitest";
import type { ServerHealthSamplePoint } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  computeTimeScaledX,
  downsampleHealthPoints,
  findNearestXIndex,
  MAX_PLOTTED_HEALTH_POINTS,
  pickTimeTickIndices,
  sampleHighlights,
} from "./charts-health-series.ts";

function makePoint(
  capturedAt: string,
  tps1m = 20,
  msptAvg = 15,
): ServerHealthSamplePoint {
  return {
    capturedAt,
    tps1m,
    tps5m: tps1m,
    tps15m: tps1m,
    msptAvg,
    msptP95: msptAvg + 4,
    msptMax: msptAvg + 8,
    heapUsedMb: 4096,
    heapMaxMb: 12_288,
    loadedChunks: 1200,
    entities: 500,
    onlinePlayers: 8,
    activeBots: 2,
  };
}

describe("health chart series helpers", () => {
  test("a point omitted from the drawing can still be inspected and pinned", () => {
    const points = Array.from({ length: 1200 }, (_, i) => ({
      ...makePoint(new Date(i * 60_000).toISOString(), i === 11 ? 10 : 20),
      onlinePlayers: i === 417 ? 91 : 7,
      entities: i === 918 ? 5200 : 800,
    }));
    const drawing = downsampleHealthPoints(points, [(point) => point.tps1m]);
    expect(drawing).not.toContain(points[417]);
    const source = computeTimeScaledX(points, 0, 1199);
    expect(findNearestXIndex(source, 416.8)).toBe(417);
    expect(findNearestXIndex(source, 416.5)).toBe(416);
    expect(sampleHighlights(points)).toEqual({
      lowTps: points[11],
      peakPlayers: points[417],
      peakEntities: points[918],
    });
  });

  test("downsamples large 30d series to bounded count while preserving extrema and endpoints", () => {
    const startMs = Date.parse("2026-11-01T00:00:00Z");
    const points: ServerHealthSamplePoint[] = [];
    for (let i = 0; i < 2000; i += 1) {
      const iso = new Date(startMs + i * 60_000).toISOString();
      const tps = i === 777 ? 11.2 : 19.9;
      const mspt = i === 1234 ? 88.5 : 14;
      points.push(makePoint(iso, tps, mspt));
    }

    const sampled = downsampleHealthPoints(points, [
      (p) => p.tps1m,
      (p) => p.msptAvg,
    ]);
    expect(sampled.length).toBeLessThanOrEqual(MAX_PLOTTED_HEALTH_POINTS);
    expect(sampled[0]).toEqual(points[0]);
    expect(sampled.at(-1)).toEqual(points.at(-1));
    expect(sampled.some((p) => p.tps1m === 11.2)).toBe(true);
    expect(sampled.some((p) => p.msptAvg === 88.5)).toBe(true);
  });

  test("scales x positions proportionally by elapsed capturedAt time and guards zero-span", () => {
    const points = [
      makePoint("2026-11-22T00:00:00Z"),
      makePoint("2026-11-22T01:00:00Z"),
      makePoint("2026-11-22T04:00:00Z"),
    ];
    const xs = computeTimeScaledX(points, 50, 400);
    expect(xs).toEqual([50, 150, 450]);
    expect(findNearestXIndex(xs, 99)).toBe(0);
    expect(findNearestXIndex(xs, 101)).toBe(1);
    expect(findNearestXIndex(xs, 301)).toBe(2);
    expect(pickTimeTickIndices(xs, 50, 400)).toEqual([0, 1, 2]);

    const sameTs = [
      makePoint("2026-11-22T00:00:00Z"),
      makePoint("2026-11-22T00:00:00Z"),
    ];
    expect(computeTimeScaledX(sameTs, 50, 400)).toEqual([250, 250]);
  });
});
