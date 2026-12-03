import { describe, expect, test } from "vitest";
import { compareFixture } from "#src/lib/compare/compare-fixtures.ts";
import { lanePanel } from "#src/lib/compare/compare-lane.ts";

function withLane(left: [number, number], right: [number, number]) {
  return compareFixture({
    lane: {
      status: "available",
      left: { games: left[0], ahead: left[1] },
      right: { games: right[0], ahead: right[1] },
    },
  });
}

describe("lanePanel", () => {
  test("states each person's ahead at 15 over their lane games", () => {
    const panel = lanePanel(compareFixture());
    expect(panel?.rows.map((row) => row.summary)).toEqual([
      "Ahead in 11 of 19 lane games",
      "Ahead in 8 of 13 lane games",
    ]);
    expect(panel?.rows.map((row) => row.percent)).toEqual([58, 62]);
    expect(panel?.lead).toBe(
      "RiverQuartz is ahead at 15 minutes a little more often",
    );
  });

  test("says you for the viewer, and more when the gap is wide", () => {
    expect(lanePanel(withLane([20, 15], [20, 8]))?.lead).toBe(
      "You are ahead at 15 minutes more often",
    );
  });

  test("calls rates within three points the same", () => {
    expect(lanePanel(withLane([100, 50], [100, 52]))?.lead).toBe(
      "Both are ahead at 15 minutes about as often",
    );
  });

  test("draws no conclusion from a small sample, and keeps the counts", () => {
    const panel = lanePanel(withLane([20, 10], [4, 4]));
    expect(panel?.lead).toBeUndefined();
    expect(panel?.rows.map((row) => row.summary)).toEqual([
      "Ahead in 10 of 20 lane games",
      "Ahead in 4 of 4 lane games",
    ]);
  });

  test("lists only the person who has a lane game, and says one game in the singular", () => {
    const panel = lanePanel(withLane([0, 0], [1, 1]));
    expect(panel?.lead).toBeUndefined();
    expect(panel?.rows.map((row) => row.summary)).toEqual([
      "Ahead in 1 of 1 lane game",
    ]);
  });

  test("is nothing while lane data is unavailable or nobody has a lane game", () => {
    expect(
      lanePanel(compareFixture({ lane: { status: "unavailable" } })),
    ).toBeUndefined();
    expect(lanePanel(withLane([0, 0], [0, 0]))).toBeUndefined();
  });
});
