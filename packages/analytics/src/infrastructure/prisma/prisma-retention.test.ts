import { describe, expect, it } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import {
  MAX_RETENTION_SAMPLE_IDS,
  RetentionPruneRequestSchema,
} from "#shared/retention-contract.ts";
import {
  prismaPruneRetention,
  type RetentionPrismaClient,
} from "./prisma-retention.ts";

type CapturedQuery = {
  readonly sql: string;
  readonly values: readonly unknown[];
};

function createMockPrisma(responses: readonly (readonly unknown[])[]): {
  readonly prisma: RetentionPrismaClient;
  readonly topLevelQueries: CapturedQuery[];
  readonly txQueries: CapturedQuery[];
  readonly txCount: () => number;
} {
  let responseIndex = 0;
  let transactions = 0;
  const topLevelQueries: CapturedQuery[] = [];
  const txQueries: CapturedQuery[] = [];

  function runQuery(
    bucket: CapturedQuery[],
    query: Prisma.Sql,
  ): Promise<unknown> {
    bucket.push({ sql: query.sql, values: query.values });
    const rows = [...(responses[responseIndex] ?? [])];
    responseIndex += 1;
    return Promise.resolve(rows);
  }

  const prisma: RetentionPrismaClient = {
    $queryRaw: (query: Prisma.Sql): Promise<unknown> =>
      runQuery(topLevelQueries, query),
    $transaction: async <T>(
      fn: (tx: Pick<RetentionPrismaClient, "$queryRaw">) => Promise<T>,
    ): Promise<T> => {
      transactions += 1;
      return fn({
        $queryRaw: (query: Prisma.Sql): Promise<unknown> =>
          runQuery(txQueries, query),
      });
    },
  };

  return {
    prisma,
    topLevelQueries,
    txQueries,
    txCount: () => transactions,
  };
}

describe("prismaPruneRetention", () => {
  const now = new Date("2026-12-30T00:00:00.000Z");

  it("runs dry-run without a transaction or row locks and caps sampleIds at 20", async () => {
    const rows = Array.from({ length: 26 }, (_, idx) => ({
      id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
      occurred_at: new Date("2025-01-01T00:00:00.000Z"),
    }));
    const mock = createMockPrisma([rows]);
    const input = RetentionPruneRequestSchema.parse({
      target: "events",
      batchSize: 25,
    });

    const result = await prismaPruneRetention(mock.prisma, input, now);
    expect(mock.txCount()).toBe(0);
    expect(mock.topLevelQueries).toHaveLength(1);
    expect(mock.topLevelQueries[0]?.sql).not.toContain("FOR UPDATE");
    expect(mock.topLevelQueries[0]?.sql).not.toContain("DELETE");
    expect(result.dryRun).toBe(true);
    expect(result.matchedCount).toBe(25);
    expect(result.deletedCount).toBe(0);
    expect(result.hasMore).toBe(true);
    expect(result.sampleIds).toHaveLength(MAX_RETENTION_SAMPLE_IDS);
  });

  it("locks events with FOR UPDATE SKIP LOCKED inside $transaction and re-verifies all predicates on DELETE", async () => {
    const locked = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        occurred_at: new Date("2025-01-01T00:00:00.000Z"),
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        occurred_at: new Date("2025-01-02T00:00:00.000Z"),
      },
      {
        id: "00000000-0000-4000-8000-000000000003",
        occurred_at: new Date("2025-01-03T00:00:00.000Z"),
      },
    ];
    const deleted = [
      { id: "00000000-0000-4000-8000-000000000001" },
      { id: "00000000-0000-4000-8000-000000000002" },
    ];
    const mock = createMockPrisma([locked, deleted]);
    const input = RetentionPruneRequestSchema.parse({
      target: "events",
      retentionDays: 180,
      batchSize: 2,
      dryRun: false,
      siteKey: "scout-prod",
      excludedSiteKeys: ["ts-mc"],
      excludedIds: ["00000000-0000-4000-8000-000000000099"],
    });

    const result = await prismaPruneRetention(mock.prisma, input, now);
    expect(mock.txCount()).toBe(1);
    expect(mock.txQueries).toHaveLength(2);

    const selectSql = mock.txQueries[0]?.sql ?? "";
    expect(selectSql).toContain('FROM "events"');
    expect(selectSql).toContain("FOR UPDATE SKIP LOCKED");
    expect(selectSql).toContain('"site_key" =');
    expect(selectSql).toContain('NOT ("site_key" = ANY(');
    expect(selectSql).toContain('NOT ("id" = ANY(');

    const deleteSql = mock.txQueries[1]?.sql ?? "";
    expect(deleteSql).toContain('DELETE FROM "events"');
    expect(deleteSql).toContain("unnest(");
    expect(deleteSql).toContain('"occurred_at" <');
    expect(deleteSql).toContain('"site_key" =');
    expect(deleteSql).toContain('NOT ("site_key" = ANY(');
    expect(deleteSql).toContain('NOT ("id" = ANY(');
    expect(deleteSql).toContain('RETURNING "id"::text AS id');

    expect(result.dryRun).toBe(false);
    expect(result.matchedCount).toBe(2);
    expect(result.deletedCount).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.sampleIds).toEqual([
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
    ]);
  });

  it("locks console_telemetry with FOR UPDATE SKIP LOCKED and skips DELETE when batch is empty", async () => {
    const mock = createMockPrisma([
      [{ id: "00000000-0000-4000-8000-000000000010" }],
      [{ id: "00000000-0000-4000-8000-000000000010" }],
    ]);
    const input = RetentionPruneRequestSchema.parse({
      target: "console_telemetry",
      batchSize: 5,
      dryRun: false,
      excludedConsoles: ["hub"],
      excludedIds: ["00000000-0000-4000-8000-000000000011"],
    });

    const result = await prismaPruneRetention(mock.prisma, input, now);
    expect(mock.txCount()).toBe(1);
    expect(mock.txQueries).toHaveLength(2);
    expect(mock.txQueries[0]?.sql).toContain('FROM "console_telemetry"');
    expect(mock.txQueries[0]?.sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(mock.txQueries[1]?.sql).toContain('DELETE FROM "console_telemetry"');
    expect(mock.txQueries[1]?.sql).toContain('NOT ("console" = ANY(');
    expect(mock.txQueries[1]?.sql).toContain('NOT ("id" = ANY(');
    expect(result.retentionDays).toBe(90);
    expect(result.deletedCount).toBe(1);
    expect(result.hasMore).toBe(false);

    const emptyMock = createMockPrisma([[]]);
    const emptyResult = await prismaPruneRetention(
      emptyMock.prisma,
      input,
      now,
    );
    expect(emptyMock.txQueries).toHaveLength(1);
    expect(emptyResult.matchedCount).toBe(0);
    expect(emptyResult.deletedCount).toBe(0);
    expect(emptyResult.hasMore).toBe(false);
  });
});
