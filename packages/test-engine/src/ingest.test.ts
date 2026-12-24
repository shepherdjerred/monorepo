import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import { createPrismaClient } from "./db.ts";
import { buildSampleEvalRuns } from "./fixtures-rich.ts";
import { buildSampleRuns } from "./fixtures.ts";
import {
  DEFAULT_MAX_CONCURRENT_INGESTS,
  MAX_INGEST_BODY_BYTES,
} from "./ingest.ts";
import { InMemoryTestEngineRepository } from "./repository-memory.ts";
import { ingestRunInPrisma } from "./repository-prisma-ingest.ts";
import { createApp } from "./server.ts";

const fixedNow = new Date("2026-12-22T12:00:00.000Z");
const UNUSED_DB_URL = "postgres://postgres@127.0.0.1:1/x";
const alwaysReady = () => Promise.resolve(true);

const TransientErrorBodySchema = z.object({
  error: z.string(),
  code: z.string(),
});

function stubMethod(target: object, key: string, impl: unknown): void {
  Reflect.set(target, key, impl);
}

function createGate(): {
  readonly promise: Promise<boolean>;
  readonly open: () => void;
} {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  return { promise, open: () => resolve(true) };
}

describe("test-engine ingest concurrency guard and transient error mapping", () => {
  test("bounds concurrent POST /api/ingest/run executions and drains queued requests", async () => {
    const [basePayload] = buildSampleRuns(fixedNow);
    if (basePayload === undefined) {
      throw new Error("Expected a sample run payload");
    }

    const repository = new InMemoryTestEngineRepository(() => fixedNow);
    const originalIngestRun = repository.ingestRun.bind(repository);
    let inFlight = 0;
    let maxObservedInFlight = 0;
    const gates: ReturnType<typeof createGate>[] = [];

    vi.spyOn(repository, "ingestRun").mockImplementation(async (payload) => {
      inFlight += 1;
      maxObservedInFlight = Math.max(maxObservedInFlight, inFlight);
      const gate = createGate();
      gates.push(gate);
      try {
        await gate.promise;
        return await originalIngestRun(payload);
      } finally {
        inFlight -= 1;
      }
    });

    const app = createApp({
      repository,
      ready: alwaysReady,
      ingestToken: undefined,
      maxConcurrentIngests: 2,
    });

    const requests = Array.from({ length: 6 }, (_, index) =>
      app.request("/api/ingest/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...basePayload,
          pipelineNumber: 5000 + index,
        }),
      }),
    );

    await vi.waitFor(() => {
      expect(gates).toHaveLength(2);
    });
    expect(maxObservedInFlight).toBe(2);
    expect(inFlight).toBe(2);

    gates[0]?.open();
    gates[1]?.open();
    await vi.waitFor(() => {
      expect(gates).toHaveLength(4);
    });
    expect(maxObservedInFlight).toBe(2);

    gates[2]?.open();
    gates[3]?.open();
    await vi.waitFor(() => {
      expect(gates).toHaveLength(6);
    });
    expect(maxObservedInFlight).toBe(2);

    gates[4]?.open();
    gates[5]?.open();

    const responses = await Promise.all(requests);
    expect(responses.every((res) => res.status === 200)).toBe(true);
    expect(inFlight).toBe(0);
    expect(DEFAULT_MAX_CONCURRENT_INGESTS).toBe(4);
  });

  test("releases concurrency slot when an in-flight ingest fails", async () => {
    const [basePayload] = buildSampleRuns(fixedNow);
    if (basePayload === undefined) {
      throw new Error("Expected a sample run payload");
    }

    const repository = new InMemoryTestEngineRepository(() => fixedNow);
    const originalIngestRun = repository.ingestRun.bind(repository);
    let callCount = 0;

    vi.spyOn(repository, "ingestRun").mockImplementation(async (payload) => {
      callCount += 1;
      if (callCount === 1) {
        throw new Prisma.PrismaClientKnownRequestError(
          "Unable to start a transaction in the given time",
          { code: "P2028", clientVersion: "test" },
        );
      }
      return originalIngestRun(payload);
    });

    const app = createApp({
      repository,
      ready: alwaysReady,
      ingestToken: undefined,
      maxConcurrentIngests: 1,
    });

    const [first, second] = await Promise.all([
      app.request("/api/ingest/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(basePayload),
      }),
      app.request("/api/ingest/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...basePayload, pipelineNumber: 5100 }),
      }),
    ]);

    expect(first.status).toBe(503);
    expect(second.status).toBe(200);
  });

  test("maps Prisma P2024 and P2028 to HTTP 503 with Retry-After on run and eval ingest", async () => {
    const [runPayload] = buildSampleRuns(fixedNow);
    const [evalPayload] = buildSampleEvalRuns(fixedNow);
    if (runPayload === undefined || evalPayload === undefined) {
      throw new Error("Expected sample run and eval payloads");
    }

    const warnings: unknown[][] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args) => {
      warnings.push(args);
    });
    try {
      for (const code of ["P2024", "P2028"] as const) {
        const repository = new InMemoryTestEngineRepository(() => fixedNow);
        const transientError = new Prisma.PrismaClientKnownRequestError(
          `Transient error ${code}`,
          { code, clientVersion: "test" },
        );
        vi.spyOn(repository, "ingestRun").mockRejectedValue(transientError);
        vi.spyOn(repository, "ingestEval").mockRejectedValue(transientError);

        const app = createApp({
          repository,
          ready: alwaysReady,
          ingestToken: undefined,
        });

        const runRes = await app.request("/api/ingest/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(runPayload),
        });
        expect(runRes.status).toBe(503);
        expect(runRes.headers.get("retry-after")).toBe("2");
        expect(TransientErrorBodySchema.parse(await runRes.json())).toEqual({
          error: "Database temporarily busy; retry shortly",
          code,
        });

        const evalRes = await app.request("/api/ingest/eval", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(evalPayload),
        });
        expect(evalRes.status).toBe(503);
        expect(evalRes.headers.get("retry-after")).toBe("2");
        expect(TransientErrorBodySchema.parse(await evalRes.json())).toEqual({
          error: "Database temporarily busy; retry shortly",
          code,
        });
      }
      const transientWarnings = warnings.filter(
        ([first]) =>
          typeof first === "string" &&
          first.includes("test_engine_ingest_transient_db_error"),
      );
      expect(transientWarnings).toHaveLength(4);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

function guardedApp(ingestToken = "guard-token") {
  return createApp({
    repository: new InMemoryTestEngineRepository(() => fixedNow),
    ready: alwaysReady,
    ingestToken,
  });
}

/** One mebibyte past the limit, sent without a Content-Length. */
function oversizedStream(onPull?: () => void) {
  const chunk = new Uint8Array(1024 * 1024);
  let remaining = MAX_INGEST_BODY_BYTES / chunk.length + 1;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        onPull?.();
        controller.enqueue(chunk);
        remaining -= 1;
        if (remaining === 0) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

describe("ingest guards", () => {
  const INGEST_PATHS = ["/api/ingest/run", "/api/ingest/eval"] as const;
  const authorized = {
    "Content-Type": "application/json",
    Authorization: "Bearer guard-token",
  };

  test.each(INGEST_PATHS)(
    "%s answers 413 to a declared or streamed oversized body",
    async (path) => {
      const app = guardedApp();
      const declared = await app.request(path, {
        method: "POST",
        headers: {
          ...authorized,
          "Content-Length": String(MAX_INGEST_BODY_BYTES + 1),
        },
        body: "{}",
      });
      const streamed = await app.request(path, {
        method: "POST",
        headers: authorized,
        body: oversizedStream(),
      });
      for (const response of [declared, streamed]) {
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({
          error: "Ingest payload exceeds the 67108864-byte limit",
          maxBytes: MAX_INGEST_BODY_BYTES,
        });
      }
    },
  );

  test.each(INGEST_PATHS)(
    "%s rejects an unauthorized caller without reading the body",
    async (path) => {
      let pulls = 0;
      const response = await guardedApp().request(path, {
        method: "POST",
        body: oversizedStream(() => {
          pulls += 1;
        }),
      });
      expect(response.status).toBe(401);
      expect(pulls).toBe(0);
    },
  );

  test("an empty configured token rejects every caller", async () => {
    const response = await guardedApp("").request("/api/ingest/run", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  test("accepts a payload the size of the largest real run", async () => {
    const [sample] = buildSampleRuns(fixedNow);
    const template = sample?.testCases[0];
    if (sample === undefined || template === undefined) {
      throw new Error("Expected a sample run payload with a test case");
    }
    // Pipeline 29936: 53,213 cases, 15,369,581 bytes.
    const body = JSON.stringify({
      ...sample,
      testCases: Array.from({ length: 53_213 }, (_, index) => ({
        ...template,
        caseName: `case ${String(index)} `.padEnd(130, "x"),
      })),
    });
    expect(body.length).toBeGreaterThan(15_369_581);
    const response = await guardedApp().request("/api/ingest/run", {
      method: "POST",
      headers: authorized,
      body,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ testCasesIngested: 53_213 });
  });
});

describe("ingestRunInPrisma pre-transaction syncTestCases", () => {
  test("executes syncTestCases on root prisma client before opening $transaction", async () => {
    const [sample] = buildSampleRuns(fixedNow);
    if (sample === undefined) {
      throw new Error("Expected a sample run payload");
    }

    const phases: string[] = [];
    const staleDate = new Date(
      new Date(sample.startedAt).getTime() - 2 * 60 * 60 * 1000,
    );

    const prisma = createPrismaClient(UNUSED_DB_URL);
    const tx = createPrismaClient(UNUSED_DB_URL);

    const txQueryRaw = vi.fn(async () => {
      phases.push("tx.$queryRaw");
      return [];
    });
    const txExecuteRaw = vi.fn(async () => {
      phases.push("tx.$executeRaw");
      return 0;
    });
    stubMethod(tx, "$queryRaw", txQueryRaw);
    stubMethod(tx, "$executeRaw", txExecuteRaw);
    stubMethod(
      tx.testRun,
      "createManyAndReturn",
      vi.fn(async () => {
        phases.push("tx.testRun.createManyAndReturn");
        return [{ id: "run-1" }];
      }),
    );
    stubMethod(
      tx.testExecution,
      "deleteMany",
      vi.fn(async () => {
        phases.push("tx.testExecution.deleteMany");
        return { count: 0 };
      }),
    );
    stubMethod(
      tx.testExecution,
      "createMany",
      vi.fn(async () => {
        phases.push("tx.testExecution.createMany");
        return { count: sample.testCases.length };
      }),
    );
    stubMethod(
      tx.coverageRun,
      "deleteMany",
      vi.fn(async () => {
        phases.push("tx.coverageRun.deleteMany");
        return { count: 0 };
      }),
    );
    stubMethod(
      tx.coverageRun,
      "create",
      vi.fn(async () => {
        phases.push("tx.coverageRun.create");
        return { id: "cov-1" };
      }),
    );

    let queryCall = 0;
    stubMethod(
      prisma,
      "$queryRaw",
      vi.fn(async () => {
        queryCall += 1;
        phases.push(`prisma.$queryRaw#${String(queryCall)}`);
        if (queryCall === 1) {
          const first = sample.testCases[0];
          return first === undefined
            ? []
            : [
                {
                  id: "case-0",
                  workspace: first.workspace,
                  suiteName: first.suiteName,
                  caseName: first.caseName,
                  lastSeenAt: staleDate,
                },
              ];
        }
        return sample.testCases.slice(1).map((tc, index) => ({
          id: `case-${String(index + 1)}`,
          workspace: tc.workspace,
          suiteName: tc.suiteName,
          caseName: tc.caseName,
        }));
      }),
    );
    stubMethod(
      prisma,
      "$executeRaw",
      vi.fn(async () => {
        phases.push("prisma.$executeRaw");
        return 1;
      }),
    );
    stubMethod(
      prisma,
      "$transaction",
      vi.fn(
        async (fn: (client: Prisma.TransactionClient) => Promise<unknown>) => {
          phases.push("prisma.$transaction:start");
          const res = await fn(tx);
          phases.push("prisma.$transaction:end");
          return res;
        },
      ),
    );

    const result = await ingestRunInPrisma(prisma, sample, fixedNow);
    expect(result).toEqual({
      runId: "run-1",
      created: true,
      testCasesIngested: sample.testCases.length,
      coverageWorkspacesIngested: sample.coverage?.length ?? 0,
    });

    expect(phases).toEqual([
      "prisma.$queryRaw#1",
      "prisma.$queryRaw#2",
      "prisma.$executeRaw",
      "prisma.$transaction:start",
      "tx.testRun.createManyAndReturn",
      "tx.testExecution.deleteMany",
      "tx.testExecution.createMany",
      "tx.coverageRun.deleteMany",
      "tx.coverageRun.create",
      "prisma.$transaction:end",
    ]);
    expect(txQueryRaw).not.toHaveBeenCalled();
    expect(txExecuteRaw).not.toHaveBeenCalled();
  });
});
