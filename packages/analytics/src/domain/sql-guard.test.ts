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

    const escapeLitRes = validateReadOnlySql(String.raw`SELECT E'foo\nbar'`);
    expect(escapeLitRes.ok).toBe(true);

    const quotedAliasRes = validateReadOnlySql(
      `SELECT site_key AS "site's key" FROM public_sites`,
    );
    expect(quotedAliasRes.ok).toBe(true);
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
      String.raw`SELECT E'\''); COMMIT; DELETE FROM events; --'`,
      String.raw`SELECT e'\''); COMMIT; DELETE FROM events; --'`,
      "SELECT E'unterminated\\",
      "SELECT $é$'$é$; COMMIT; DELETE FROM events",
      `SELECT "a'b"; COMMIT; DELETE FROM events; -- '`,
      'SELECT "unterminated',
      "SELECT $1",
      "SELECT 1; COMMIT",
      "SELECT 1; ROLLBACK",
      "SELECT set_config('role', 'postgres', false)",
      `SELECT "set_config"('role', 'postgres', false)`,
    ];

    for (const q of badQueries) {
      const res = validateReadOnlySql(q);
      expect(res.ok, `expected rejection for: ${q}`).toBe(false);
    }
  });
});
