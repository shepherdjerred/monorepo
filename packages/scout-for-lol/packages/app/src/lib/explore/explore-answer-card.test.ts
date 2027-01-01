import { describe, expect, test } from "vitest";
import { rateAnswer } from "#src/lib/explore/explore-answer-card.ts";
import { rankedRateResult } from "#src/lib/storybook/story-fixtures.ts";

const DUO = [
  { name: "RiverQuartz", won: 16, games: 24 },
  { name: "TidalWren", won: 11, games: 19 },
  { name: "Oakheart", won: 5, games: 11 },
];

describe("rateAnswer", () => {
  test("reads the ring, bars and counts from the recorded evidence", () => {
    const { preview, visualization } = rankedRateResult({ rows: DUO });
    const answer = rateAnswer(preview, visualization);
    expect(answer?.headline).toBe("RiverQuartz, 16 of 24 won");
    expect(answer?.ring).toEqual({ value: 16, total: 24 });
    expect(answer?.rows.map((row) => row.percent)).toEqual([
      "67%",
      "58%",
      "45%",
    ]);
    expect(answer?.games).toBe(
      "RiverQuartz 24 games, TidalWren 19, Oakheart 11.",
    );
  });

  test("says what another rate is, and falls back to the percentage", () => {
    const named = rankedRateResult({ rows: DUO, label: "First Blood Rate" });
    expect(rateAnswer(named.preview, named.visualization)?.headline).toBe(
      "RiverQuartz, 67% first blood rate",
    );
    const coded = rankedRateResult({ rows: DUO, label: "wr_14d" });
    expect(rateAnswer(coded.preview, coded.visualization)?.headline).toBe(
      "RiverQuartz, 67%",
    );
  });

  test("has nothing to say without counts", () => {
    const { preview, visualization } = rankedRateResult({ rows: DUO });
    expect(rateAnswer(preview, null)).toBeNull();
    const old = {
      ...visualization,
      series: visualization.series.map((series) => ({
        ...series,
        points: series.points.map((point) => ({
          ...point,
          evidence: { sampleSize: point.evidence.sampleSize },
        })),
      })),
    };
    expect(rateAnswer(preview, old)).toBeNull();
  });

  test("leaves results over time and results led by a lower rate alone", () => {
    const { preview, visualization } = rankedRateResult({ rows: DUO });
    expect(
      rateAnswer(preview, { ...visualization, bucket: "week" }),
    ).toBeNull();
    const byGames = rankedRateResult({ rows: DUO.toReversed() });
    expect(rateAnswer(byGames.preview, byGames.visualization)).toBeNull();
  });

  test("does not draw a value the counts do not give", () => {
    const { preview, visualization } = rankedRateResult({ rows: DUO });
    const smoothed = {
      ...visualization,
      series: visualization.series.map((series) => ({
        ...series,
        points: series.points.map((point) => ({ ...point, value: 0.5 })),
      })),
    };
    expect(rateAnswer(preview, smoothed)).toBeNull();
  });
});
