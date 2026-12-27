import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import { recountDay } from "./backfill.ts";

function createFakePrisma(
  countedRuns: readonly { readonly id: string; readonly countedDay: string }[],
) {
  const queries: Prisma.Sql[] = [];
  const executions: Prisma.Sql[] = [];
  const tx = {
    $queryRaw: vi.fn((query: Prisma.Sql) => {
      queries.push(query);
      return Promise.resolve(countedRuns);
    }),
    $executeRaw: vi.fn((query: Prisma.Sql) => {
      executions.push(query);
      return Promise.resolve(0);
    }),
  };
  const prisma = {
    $transaction: async <T>(
      callback: (client: typeof tx) => Promise<T>,
    ): Promise<T> => callback(tx),
  };
  return {
    prisma,
    queries,
    executions,
  };
}

describe("recountDay", () => {
  it("rewrites run_workspace_stats for all counted runs on the day, not only stale ones", async () => {
    const { prisma, queries, executions } = createFakePrisma([
      { id: "run-pre-7317", countedDay: "2026-12-25" },
      { id: "run-moved-stale", countedDay: "2026-12-24" },
    ]);

    await recountDay(prisma, "2026-12-25");

    expect(queries).toHaveLength(1);
    const selectSql = queries[0]?.strings.join("?") ?? "";
    expect(selectSql).toContain("summarised_ingest_at IS NOT NULL");
    expect(selectSql).not.toContain("summarised_ingest_at <> ingested_at");

    const workspaceDeletes = executions.filter((query) =>
      query.strings.join("?").includes("DELETE FROM run_workspace_stats"),
    );
    const workspaceInserts = executions.filter((query) =>
      query.strings.join("?").includes("INSERT INTO run_workspace_stats"),
    );
    expect(workspaceDeletes.map((query) => query.values)).toEqual([
      ["run-pre-7317"],
      ["run-moved-stale"],
    ]);
    expect(workspaceInserts).toHaveLength(2);
    // Uses #7317 stored-status-only flaky/passed counts (not retries > 0).
    for (const insert of workspaceInserts) {
      const sql = insert.strings.join("?");
      expect(sql).toContain("te.status = 'flaky'");
      expect(sql).not.toContain("te.retries");
    }

    const dayDeletes = executions.filter((query) =>
      query.strings.join("?").includes("DELETE FROM test_day_stats"),
    );
    expect(dayDeletes.map((query) => query.values)).toEqual([
      ["2026-12-25"],
      ["2026-12-24"],
    ]);
  });
});
