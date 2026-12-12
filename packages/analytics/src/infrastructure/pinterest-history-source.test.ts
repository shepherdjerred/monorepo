import { describe, expect, test } from "vitest";
import {
  readStablePinterestCampaigns,
  readStablePinterestHistory,
} from "./pinterest-history-source.ts";

const columns = ["date", "campaign_id", "impression_1", "impression_2"];
const columnTypes = [
  "Nullable(String)",
  "Nullable(String)",
  "Nullable(Int64)",
  "Nullable(Int64)",
];
const row = ["2026-05-13", "123", "9007199254740993", null];
const window = { start: "2026-05-01", end: "2026-06-01" };

function fakeSource(options: {
  readonly columns: string[];
  readonly types: string[];
  readonly count: number;
  readonly rows: (sql: string, call: number) => (string | null)[][];
  readonly missingKeys?: number;
  readonly typeDrift?: boolean;
}) {
  let reads = 0;
  let typeReads = 0;
  return {
    query: (sql: string) => {
      if (sql.includes("LIMIT 0"))
        return Promise.resolve({ columns: options.columns, results: [] });
      if (sql.includes("toTypeName")) {
        typeReads++;
        const types =
          options.typeDrift === true && typeReads > 1
            ? ["String", ...options.types.slice(1)]
            : options.types;
        return Promise.resolve({ columns: options.columns, results: [types] });
      }
      if (sql.includes("WHERE isNull("))
        return Promise.resolve({
          columns: ["row_count"],
          results: [[options.missingKeys ?? 0]],
        });
      if (sql.includes("count()"))
        return Promise.resolve({
          columns: ["row_count"],
          results: [[options.count]],
        });
      reads++;
      return Promise.resolve({
        columns: options.columns,
        results: options.rows(sql, reads),
      });
    },
    reads: () => reads,
  };
}

describe("Pinterest history extraction", () => {
  test("checks source count and reads twice without coercing NULL or integers", async () => {
    const source = fakeSource({
      columns,
      types: columnTypes,
      count: 1,
      rows: () => [row],
    });
    const result = await readStablePinterestHistory({
      ...window,
      query: source.query,
    });
    expect(source.reads()).toBe(2);
    expect(result.rows).toEqual([row]);
  });

  test("rejects content and source-type changes even when count is unchanged", async () => {
    const changed = fakeSource({
      columns,
      types: columnTypes,
      count: 1,
      rows: (_sql, call) => [
        call === 1 ? row : ["2026-05-13", "123", "4", null],
      ],
    });
    await expect(
      readStablePinterestHistory({ ...window, query: changed.query }),
    ).rejects.toThrow("source changed");
    const changedType = fakeSource({
      columns,
      types: columnTypes,
      count: 1,
      rows: () => [row],
      typeDrift: true,
    });
    await expect(
      readStablePinterestHistory({ ...window, query: changedType.query }),
    ).rejects.toThrow("source changed");
  });

  test("rejects undated rows and injection in boundary dates", async () => {
    const source = fakeSource({
      columns,
      types: columnTypes,
      count: 1,
      rows: () => [row],
      missingKeys: 1,
    });
    await expect(
      readStablePinterestHistory({ ...window, query: source.query }),
    ).rejects.toThrow("without dates");
    await expect(
      readStablePinterestHistory({
        start: "2026-05-01' OR 1=1",
        end: window.end,
        query: source.query,
      }),
    ).rejects.toThrow("invalid Pinterest history window");
  });

  test("uses the last campaign key to read every page twice", async () => {
    const page = Array.from({ length: 1000 }, (_, index) => [
      "2026-05-13",
      String(index).padStart(4, "0"),
      null,
      "0",
    ]);
    const source = fakeSource({
      columns,
      types: columnTypes,
      count: 1001,
      rows: (sql) =>
        sql.includes("campaign_id > '0999'")
          ? [["2026-05-13", "1000", null, "0"]]
          : page,
    });
    const result = await readStablePinterestHistory({
      ...window,
      query: source.query,
    });
    expect(source.reads()).toBe(4);
    expect(result.rowCount).toBe(1001);
  });
});

describe("Pinterest campaign source extraction", () => {
  const names = ["id", "name", "status"];
  const types = ["Nullable(String)", "Nullable(String)", "Nullable(String)"];

  test("preserves dimensions in independent repeated reads", async () => {
    const source = fakeSource({
      columns: names,
      types,
      count: 1,
      rows: () => [["123", "Example", null]],
    });
    const result = await readStablePinterestCampaigns(source.query);
    expect(result.rows).toEqual([["123", "Example", null]]);
    expect(result.columnTypes).toEqual(types);
  });

  test("rejects changing dimensions", async () => {
    const source = fakeSource({
      columns: names,
      types,
      count: 1,
      rows: (_sql, call) => [["123", call === 1 ? "Before" : "After", null]],
    });
    await expect(readStablePinterestCampaigns(source.query)).rejects.toThrow(
      "campaigns changed",
    );
  });
});
