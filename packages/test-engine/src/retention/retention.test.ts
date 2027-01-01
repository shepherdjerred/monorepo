import { describe, expect, test } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import { InMemoryTestEngineRepository } from "@shepherdjerred/test-engine/store/repository-memory.ts";
import { createApp } from "@shepherdjerred/test-engine/server.ts";
import {
  computeRetentionCutoff,
  DEFAULT_RETENTION_BATCH_LIMIT,
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_BATCH_LIMIT,
  MAX_RETENTION_SAMPLE_IDS,
  RetentionPruneRequestSchema,
  RetentionPruneResultSchema,
} from "./contract.ts";
import {
  pruneRetentionInPrisma,
  type RetentionPrismaClient,
} from "./prisma.ts";

const FIXED_NOW = new Date("2026-12-30T12:00:00.000Z");

type RecordedSql = {
  readonly sql: string;
  readonly values: readonly unknown[];
  readonly inTx: boolean;
};

class StubRetentionPrisma implements RetentionPrismaClient {
  readonly recorded: RecordedSql[] = [];
  transactions = 0;
  private readonly queue: (readonly unknown[])[];

  constructor(responses: readonly (readonly unknown[])[]) {
    this.queue = [...responses];
  }

  private exec(inTx: boolean, query: Prisma.Sql): Promise<unknown> {
    this.recorded.push({ sql: query.sql, values: query.values, inTx });
    return Promise.resolve([...(this.queue.shift() ?? [])]);
  }

  $queryRaw = (query: Prisma.Sql): Promise<unknown> => this.exec(false, query);

  $transaction = async <T>(
    fn: (tx: Pick<RetentionPrismaClient, "$queryRaw">) => Promise<T>,
  ): Promise<T> => {
    this.transactions += 1;
    return fn({
      $queryRaw: (query: Prisma.Sql): Promise<unknown> =>
        this.exec(true, query),
    });
  };
}

describe("RetentionPruneRequestSchema", () => {
  test("defaults to 30-day dry-run with bounded batchLimit of 500", () => {
    const parsed = RetentionPruneRequestSchema.parse({});
    expect(parsed).toEqual({
      retentionDays: DEFAULT_RETENTION_DAYS,
      batchLimit: DEFAULT_RETENTION_BATCH_LIMIT,
      dryRun: true,
      excludedRunIds: [],
    });
    expect(parsed.retentionDays).toBe(30);
    expect(parsed.batchLimit).toBe(500);
    expect(parsed.dryRun).toBe(true);
  });

  test("enforces retentionDays and batchLimit bounds and rejects unknown keys", () => {
    expect(
      RetentionPruneRequestSchema.safeParse({ retentionDays: 0 }).success,
    ).toBe(false);
    expect(
      RetentionPruneRequestSchema.safeParse({ retentionDays: 3651 }).success,
    ).toBe(false);
    expect(
      RetentionPruneRequestSchema.safeParse({ batchLimit: 0 }).success,
    ).toBe(false);
    expect(
      RetentionPruneRequestSchema.safeParse({
        batchLimit: MAX_RETENTION_BATCH_LIMIT + 1,
      }).success,
    ).toBe(false);
    expect(
      RetentionPruneRequestSchema.safeParse({
        batchLimit: MAX_RETENTION_BATCH_LIMIT,
      }).success,
    ).toBe(true);
    expect(
      RetentionPruneRequestSchema.safeParse({ unexpected: true }).success,
    ).toBe(false);
  });

  test("computes exact UTC cutoff timestamp", () => {
    expect(computeRetentionCutoff(30, FIXED_NOW).toISOString()).toBe(
      "2026-11-30T12:00:00.000Z",
    );
    expect(computeRetentionCutoff(7, FIXED_NOW).toISOString()).toBe(
      "2026-12-23T12:00:00.000Z",
    );
  });
});

describe("pruneRetentionInPrisma", () => {
  test("runs dry-run read-only without $transaction or FOR UPDATE and caps sampleRunIds at 20", async () => {
    const candidateRows = Array.from({ length: 26 }, (_, index) => ({
      id: `run-${String(index + 1).padStart(3, "0")}`,
    }));
    const stub = new StubRetentionPrisma([candidateRows, [{ count: 125 }]]);
    const input = RetentionPruneRequestSchema.parse({ batchLimit: 25 });

    const result = RetentionPruneResultSchema.parse(
      await pruneRetentionInPrisma(stub, input, FIXED_NOW),
    );

    expect(stub.transactions).toBe(0);
    expect(stub.recorded).toHaveLength(2);
    expect(stub.recorded.every((item) => !item.inTx)).toBe(true);
    expect(stub.recorded[0]?.sql).toContain('FROM "test_runs"');
    expect(stub.recorded[0]?.sql).not.toContain("FOR UPDATE");
    expect(stub.recorded[0]?.sql).not.toContain("DELETE");
    expect(stub.recorded[1]?.sql).toContain('FROM "test_executions"');

    expect(result.dryRun).toBe(true);
    expect(result.retentionDays).toBe(30);
    expect(result.cutoff).toBe("2026-11-30T12:00:00.000Z");
    expect(result.batchLimit).toBe(25);
    expect(result.matchedRunCount).toBe(25);
    expect(result.deletedRunCount).toBe(0);
    expect(result.matchedExecutionCount).toBe(125);
    expect(result.deletedExecutionCount).toBe(0);
    expect(result.hasMore).toBe(true);
    expect(result.sampleRunIds).toHaveLength(MAX_RETENTION_SAMPLE_IDS);
    expect(result.sampleRunIds[0]).toBe("run-001");
  });

  test("skips execution count query during dry-run when no runs match", async () => {
    const stub = new StubRetentionPrisma([[]]);
    const input = RetentionPruneRequestSchema.parse({});

    const result = await pruneRetentionInPrisma(stub, input, FIXED_NOW);
    expect(stub.transactions).toBe(0);
    expect(stub.recorded).toHaveLength(1);
    expect(result.matchedRunCount).toBe(0);
    expect(result.matchedExecutionCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.sampleRunIds).toEqual([]);
  });

  test("locks candidate runs with FOR UPDATE SKIP LOCKED inside $transaction and re-verifies predicates on DELETE", async () => {
    const locked = [
      { id: "run-old-1" },
      { id: "run-old-2" },
      { id: "run-old-3" },
    ];
    const deleted = [{ id: "run-old-1" }, { id: "run-old-2" }];
    const stub = new StubRetentionPrisma([locked, [{ count: 42 }], deleted]);
    const input = RetentionPruneRequestSchema.parse({
      retentionDays: 30,
      batchLimit: 2,
      dryRun: false,
      excludedRunIds: ["run-pinned"],
    });

    const result = RetentionPruneResultSchema.parse(
      await pruneRetentionInPrisma(stub, input, FIXED_NOW),
    );

    expect(stub.transactions).toBe(1);
    expect(stub.recorded).toHaveLength(3);
    expect(stub.recorded.every((item) => item.inTx)).toBe(true);

    const selectSql = stub.recorded[0]?.sql ?? "";
    expect(selectSql).toContain('FROM "test_runs"');
    expect(selectSql).toContain('"started_at" <');
    expect(selectSql).toContain('NOT ("id" = ANY(');
    expect(selectSql).toContain("FOR UPDATE SKIP LOCKED");

    const countSql = stub.recorded[1]?.sql ?? "";
    expect(countSql).toContain('FROM "test_executions"');

    const deleteSql = stub.recorded[2]?.sql ?? "";
    expect(deleteSql).toContain('DELETE FROM "test_runs"');
    expect(deleteSql).toContain('"started_at" <');
    expect(deleteSql).toContain('NOT ("id" = ANY(');
    expect(deleteSql).toContain('RETURNING "id"');

    expect(result.dryRun).toBe(false);
    expect(result.matchedRunCount).toBe(2);
    expect(result.deletedRunCount).toBe(2);
    expect(result.matchedExecutionCount).toBe(42);
    expect(result.deletedExecutionCount).toBe(42);
    expect(result.hasMore).toBe(true);
    expect(result.sampleRunIds).toEqual(["run-old-1", "run-old-2"]);
  });

  test("skips execution count and DELETE inside $transaction when locked batch is empty", async () => {
    const stub = new StubRetentionPrisma([[]]);
    const input = RetentionPruneRequestSchema.parse({ dryRun: false });

    const result = await pruneRetentionInPrisma(stub, input, FIXED_NOW);
    expect(stub.transactions).toBe(1);
    expect(stub.recorded).toHaveLength(1);
    expect(result.matchedRunCount).toBe(0);
    expect(result.deletedRunCount).toBe(0);
    expect(result.matchedExecutionCount).toBe(0);
    expect(result.deletedExecutionCount).toBe(0);
    expect(result.hasMore).toBe(false);
  });
});

describe("POST /api/maintenance/retention", () => {
  test("enforces Bearer auth, defaults empty body to dry-run, validates bounds, and executes live prune", async () => {
    const stub = new StubRetentionPrisma([
      [{ id: "run-1" }, { id: "run-2" }],
      [{ count: 5 }],
      [{ id: "run-1" }, { id: "run-2" }],
      [{ count: 3 }],
      [{ id: "run-1" }],
    ]);

    const app = createApp({
      repository: new InMemoryTestEngineRepository(() => FIXED_NOW),
      ready: () => Promise.resolve(true),
      ingestToken: "maintenance-secret",
      pruneRetention: (input) => pruneRetentionInPrisma(stub, input, FIXED_NOW),
    });

    const unauth = await app.request("/api/maintenance/retention", {
      method: "POST",
    });
    expect(unauth.status).toBe(401);

    const badJson = await app.request("/api/maintenance/retention", {
      method: "POST",
      headers: {
        Authorization: "Bearer maintenance-secret",
        "Content-Type": "application/json",
      },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);

    const badBounds = await app.request("/api/maintenance/retention", {
      method: "POST",
      headers: {
        Authorization: "Bearer maintenance-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ batchLimit: MAX_RETENTION_BATCH_LIMIT + 1 }),
    });
    expect(badBounds.status).toBe(400);

    const emptyBodyDryRun = await app.request("/api/maintenance/retention", {
      method: "POST",
      headers: { Authorization: "Bearer maintenance-secret" },
    });
    expect(emptyBodyDryRun.status).toBe(200);
    const dryJson = RetentionPruneResultSchema.parse(
      await emptyBodyDryRun.json(),
    );
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.retentionDays).toBe(30);
    expect(dryJson.batchLimit).toBe(500);
    expect(dryJson.matchedRunCount).toBe(2);
    expect(dryJson.deletedRunCount).toBe(0);
    expect(dryJson.matchedExecutionCount).toBe(5);
    expect(dryJson.deletedExecutionCount).toBe(0);

    const liveRes = await app.request("/api/maintenance/retention", {
      method: "POST",
      headers: {
        Authorization: "Bearer maintenance-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ dryRun: false, retentionDays: 30, batchLimit: 1 }),
    });
    expect(liveRes.status).toBe(200);
    const liveJson = RetentionPruneResultSchema.parse(await liveRes.json());
    expect(liveJson.dryRun).toBe(false);
    expect(liveJson.deletedRunCount).toBe(1);
    expect(liveJson.deletedExecutionCount).toBe(3);
    expect(liveJson.hasMore).toBe(true);
    expect(stub.transactions).toBe(1);
  });
});
