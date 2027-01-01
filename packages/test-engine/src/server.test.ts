import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  buildSampleEvalRuns,
  createRichSeededRepository,
} from "./fixtures-rich.ts";
import { buildSampleRuns, createSeededRepository } from "./fixtures.ts";
import { InMemoryTestEngineRepository } from "./store/repository-memory.ts";
import { createApp, startServer } from "./server.ts";

const alwaysReady = () => Promise.resolve(true);
const openIngest = { ready: alwaysReady, ingestToken: undefined };
const fixedNow = new Date("2026-12-06T20:00:00.000Z");

const IngestResultSchema = z.object({
  runId: z.string(),
  created: z.boolean(),
  testCasesIngested: z.number(),
  coverageWorkspacesIngested: z.number(),
});

const TrpcEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

describe("test-engine HTTP server", () => {
  test("reports health, readiness, metrics, and security headers", async () => {
    const app = createApp({
      repository: new InMemoryTestEngineRepository(),
      ...openIngest,
    });
    const response = await app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");

    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    expect(await ready.text()).toBe("ready");

    const metrics = await app.request("/metrics");
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain("test_engine_");
  });

  test("answers 404 for an unknown path", async () => {
    const response = await createApp({
      repository: new InMemoryTestEngineRepository(),
      ...openIngest,
    }).request("/nope");
    expect(response.status).toBe(404);
  });

  test("enforces Bearer auth and validates payloads on POST /api/ingest/run", async () => {
    const repository = new InMemoryTestEngineRepository(() => fixedNow);
    const app = createApp({
      repository,
      ready: alwaysReady,
      ingestToken: "secret-token-123",
    });
    const [payload] = buildSampleRuns(fixedNow);

    const unauth = await app.request("/api/ingest/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(unauth.status).toBe(401);

    const badPayload = await app.request("/api/ingest/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-token-123",
      },
      body: JSON.stringify({ pipelineNumber: -5 }),
    });
    expect(badPayload.status).toBe(400);

    const okFirst = await app.request("/api/ingest/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-token-123",
      },
      body: JSON.stringify(payload),
    });
    expect(okFirst.status).toBe(200);
    const firstJson = IngestResultSchema.parse(await okFirst.json());
    expect(firstJson.created).toBe(true);
    expect(firstJson.testCasesIngested).toBe(3);

    const okSecond = await app.request("/api/ingest/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-token-123",
      },
      body: JSON.stringify(payload),
    });
    expect(okSecond.status).toBe(200);
    const secondJson = IngestResultSchema.parse(await okSecond.json());
    expect(secondJson.created).toBe(false);
    expect(secondJson.runId).toBe(firstJson.runId);
  });

  test("serves overview, flakes, slowest, coverage, and runs over tRPC", async () => {
    const { repository, runIds } = await createSeededRepository(fixedNow);
    const app = createApp({ repository, ...openIngest });

    async function trpcGet<T extends z.ZodType>(
      procedure: string,
      input: unknown,
      schema: T,
    ): Promise<z.infer<T>> {
      const encoded = encodeURIComponent(JSON.stringify(input));
      const res = await app.request(`/trpc/${procedure}?input=${encoded}`);
      expect(res.status).toBe(200);
      const envelope = TrpcEnvelopeSchema.parse(await res.json());
      return schema.parse(envelope.result.data);
    }

    const overview = await trpcGet(
      "overview.summary",
      { windowDays: 14 },
      z.object({ totalRuns: z.number() }),
    );
    expect(overview).toEqual({ totalRuns: 3 });
    expect(await trpcGet("overview.executions", {}, z.unknown())).toMatchObject(
      { flakyTestCount: 1 },
    );

    const flakes = await trpcGet(
      "flakes.list",
      { windowDays: 14 },
      z.array(z.object({ workspace: z.string() })),
    );
    expect(flakes).toHaveLength(1);

    const slowest = await trpcGet(
      "tests.slowest",
      { windowDays: 14, runner: "playwright" },
      z.array(z.object({ workspace: z.string() })),
    );
    expect(slowest).toHaveLength(1);
    expect(slowest[0]?.workspace).toBe("@shepherdjerred/delivery");

    const trends = await trpcGet(
      "coverage.trends",
      { windowDays: 14 },
      z.array(z.unknown()),
    );
    expect(trends).toHaveLength(3);

    const byWorkspace = await trpcGet(
      "coverage.byWorkspace",
      { windowDays: 14 },
      z.array(z.unknown()),
    );
    expect(byWorkspace).toHaveLength(3);

    const runs = await trpcGet(
      "runs.list",
      { status: "passed" },
      z.array(z.unknown()),
    );
    expect(runs).toHaveLength(2);

    const detail = await trpcGet(
      "runs.detail",
      { id: runIds[0] },
      z.object({ run: z.object({ pipelineNumber: z.number() }) }),
    );
    expect(detail.run.pipelineNumber).toBe(410);
  });

  test("enforces Bearer auth on POST /api/ingest/eval and serves matrix, workspaces, and evals over tRPC", async () => {
    const repository = new InMemoryTestEngineRepository(() => fixedNow);
    const app = createApp({
      repository,
      ready: alwaysReady,
      ingestToken: "eval-secret",
    });
    const [evalPayload] = buildSampleEvalRuns(fixedNow);

    const unauth = await app.request("/api/ingest/eval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(evalPayload),
    });
    expect(unauth.status).toBe(401);

    const bad = await app.request("/api/ingest/eval", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer eval-secret",
      },
      body: JSON.stringify({ suite: "" }),
    });
    expect(bad.status).toBe(400);

    const ok = await app.request("/api/ingest/eval", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer eval-secret",
      },
      body: JSON.stringify(evalPayload),
    });
    expect(ok.status).toBe(200);
    const ingested = z
      .object({
        evalRunId: z.string(),
        metricsIngested: z.number(),
        casesIngested: z.number(),
      })
      .parse(await ok.json());
    expect(ingested.metricsIngested).toBe(2);
    expect(ingested.casesIngested).toBe(2);

    const rich = await createRichSeededRepository(fixedNow);
    const richApp = createApp({ repository: rich.repository, ...openIngest });

    const matrixRes = await richApp.request(
      `/trpc/overview.matrix?input=${encodeURIComponent(JSON.stringify({ windowDays: 14 }))}`,
    );
    expect(matrixRes.status).toBe(200);
    const matrixJson = TrpcEnvelopeSchema.parse(await matrixRes.json());
    expect(z.array(z.unknown()).parse(matrixJson.result.data)).toHaveLength(7);

    const wsRes = await richApp.request(
      `/trpc/overview.workspaces?input=${encodeURIComponent(JSON.stringify({ windowDays: 14 }))}`,
    );
    expect(wsRes.status).toBe(200);

    const suitesRes = await richApp.request(
      `/trpc/evals.suites?input=${encodeURIComponent(JSON.stringify({ windowDays: 14 }))}`,
    );
    expect(suitesRes.status).toBe(200);
    const suitesJson = TrpcEnvelopeSchema.parse(await suitesRes.json());
    expect(z.array(z.unknown()).parse(suitesJson.result.data)).toHaveLength(2);

    const evalDetailRes = await richApp.request(
      `/trpc/evals.detail?input=${encodeURIComponent(JSON.stringify({ id: rich.evalRunIds[0] }))}`,
    );
    expect(evalDetailRes.status).toBe(200);
  });
});

describe("startServer", () => {
  test("passes its bootstrap token to ingest", async () => {
    // The database is never reached: auth and validation both answer first.
    const { server, close } = startServer(0, "127.0.0.1", {
      DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/unused",
      TEST_ENGINE_INGEST_TOKEN: "real-server-token",
    });
    const postStatus = async (headers: Record<string, string>) => {
      const response = await fetch(new URL("/api/ingest/run", server.url), {
        method: "POST",
        headers,
        body: "{}",
      });
      return response.status;
    };
    try {
      expect(await postStatus({})).toBe(401);
      expect(await postStatus({ Authorization: "Bearer wrong" })).toBe(401);
      expect(
        await postStatus({ Authorization: "Bearer real-server-token" }),
      ).toBe(400);
    } finally {
      await close();
    }
  });
});
