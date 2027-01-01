import { describe, expect, test } from "vitest";
import { refusedQuery } from "#src/explore/queries/refused-query.ts";
import {
  globalLpRefusal,
  ScopeRefusedError,
} from "#src/reports/duckdb/plan-source.ts";

describe("refusedQuery", () => {
  test("sends a source without players to a query over every match", () => {
    expect(refusedQuery(new ScopeRefusedError("No players here."))).toEqual({
      refused: "No players here. Run it again with servers null.",
    });
  });

  test("never sends a global LP question back to servers null", () => {
    const { refused } = refusedQuery(globalLpRefusal());
    expect(refused).toContain(
      "LP changes are only available for your own accounts and players in your servers.",
    );
    expect(refused).toContain("run it again with their servers");
    expect(refused).toContain('"my_accounts"');
    expect(refused).not.toContain("servers null");
  });

  test("rethrows what the model cannot act on", () => {
    expect(() => refusedQuery(new Error("a bug"))).toThrow("a bug");
  });
});
