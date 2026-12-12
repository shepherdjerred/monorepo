import { describe, expect, test } from "vitest";
import { createPinterestHistorySnapshot } from "./pinterest-history-snapshot.ts";

const columns = ["date", "campaign_id", "impression_1", "impression_2"];
const columnTypes = [
  "Nullable(String)",
  "Nullable(String)",
  "Nullable(Int64)",
  "Nullable(Int64)",
];
const rows = [
  ["2026-05-13", "123", "9007199254740993", null],
  ["2026-05-14", "123", "0", ""],
] as const;

describe("Pinterest source snapshot validation", () => {
  test("preserves nullable source values and full precision", () => {
    const snapshot = createPinterestHistorySnapshot({
      columns,
      columnTypes,
      rows,
      expectedCount: 2,
    });
    expect(snapshot.rows).toEqual(rows);
    expect(snapshot.rowCount).toBe(2);
    expect(snapshot.contentSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows,
        expectedCount: 2,
      }).contentSha256,
    ).toBe(snapshot.contentSha256);
    expect(
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows: [["2026-05-13", "123", "9007199254740993", "0"], rows[1]],
        expectedCount: 2,
      }).contentSha256,
    ).not.toBe(snapshot.contentSha256);
  });

  test("rejects incomplete, duplicated or unordered extraction", () => {
    expect(() =>
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows,
        expectedCount: 3,
      }),
    ).toThrow("source row count");
    expect(() =>
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows: [rows[0], rows[0]],
        expectedCount: 2,
      }),
    ).toThrow("duplicate or unordered");
    expect(() =>
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows: [rows[1], rows[0]],
        expectedCount: 2,
      }),
    ).toThrow("duplicate or unordered");
  });

  test("rejects malformed schema and invalid row keys", () => {
    expect(() =>
      createPinterestHistorySnapshot({
        columns: ["date", "date", "campaign_id"],
        columnTypes: ["String", "String", "String"],
        rows: [],
        expectedCount: 0,
      }),
    ).toThrow("invalid source columns");
    expect(() =>
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows: [["2026-02-30", "123", "1", null]],
        expectedCount: 1,
      }),
    ).toThrow("invalid source row key");
    expect(() =>
      createPinterestHistorySnapshot({
        columns,
        columnTypes,
        rows: [["2026-05-13", "", "1", null]],
        expectedCount: 1,
      }),
    ).toThrow("invalid source row key");
  });
});
