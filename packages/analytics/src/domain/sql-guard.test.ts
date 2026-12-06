import { describe, expect, it } from "vitest";
import { validateReadOnlySql } from "./sql-guard.ts";

describe("validateReadOnlySql", () => {
  it("accepts SELECT and WITH CTE queries and strips comments and trailing semicolon", () => {
    const selectRes = validateReadOnlySql(`
      -- Count pageviews by site
      SELECT site_key, COUNT(*) AS views
      FROM resolved_events /* safe view */
      WHERE event = '$pageview' AND pathname <> '; DROP TABLE events;'
      GROUP BY site_key;
    `);
    expect(selectRes.ok).toBe(true);
    if (selectRes.ok) {
      expect(selectRes.sanitizedSql).not.toContain("--");
      expect(selectRes.sanitizedSql).not.toContain("/*");
      expect(selectRes.sanitizedSql.endsWith(";")).toBe(false);
    }

    const cteRes = validateReadOnlySql(
      "WITH top_sites AS (SELECT site_key FROM public_sites) SELECT * FROM top_sites",
    );
    expect(cteRes.ok).toBe(true);
  });

  it("rejects multi-statement queries, mutating keywords, and dangerous functions", () => {
    const badQueries = [
      "",
      "   ",
      "DELETE FROM events",
      "UPDATE persons SET properties = '{}'",
      "INSERT INTO sites VALUES ('x','x','{}','tok',true)",
      "DROP TABLE events",
      "SELECT 1; DROP TABLE events",
      "WITH x AS (DELETE FROM events RETURNING *) SELECT * FROM x",
      "SELECT pg_read_file('/etc/passwd')",
      "SELECT $$dollar_quoted$$",
      "SELECT 'unterminated",
      "/* unterminated comment SELECT 1",
    ];

    for (const q of badQueries) {
      const res = validateReadOnlySql(q);
      expect(res.ok, `expected rejection for: ${q}`).toBe(false);
    }
  });
});
