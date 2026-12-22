import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { TRPCClientError } from "@trpc/client";
import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { audit } from "#infrastructure/delivery-records.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createChangeListener } from "#infrastructure/change-feed/listener.ts";
import { createTestDatabase } from "#testing/postgres.ts";
import { seedDelivery, testOperator, testPublisher } from "#testing/seed.ts";
import { createHubTestApp, createTestApp } from "#testing/http-app.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { ApiErrorSchema, DeploymentSchema } from "#shared/contract.ts";
import type { ApprovalV2Request } from "#shared/model/approval-contract.ts";
import type { ApproveTofuPlan } from "#shared/model/route-contract.ts";

type App = ReturnType<typeof createTestApp>;

const browser = {
  "tailscale-user-login": testOperator.id,
  origin: "http://delivery.test",
};

/** The kit's typed caller, routed to the app with the given ingress headers. */
function trpcFor(app: App, headers: Record<string, string> = browser) {
  return createConsoleClient<AppRouter>({
    url: "http://delivery.test",
    fetch: async (input, init) => {
      const sent = new Headers(init?.headers);
      for (const [name, value] of Object.entries(headers))
        sent.set(name, value);
      return app.request(input, { ...init, headers: sent });
    },
  });
}

async function rest(
  app: App,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const response = await app.request(`/api/v1${path}`, {
    method: options.body === undefined ? "GET" : "POST",
    headers: {
      ...(options.headers ?? browser),
      "content-type": "application/json",
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
  const json: unknown = await response.json();
  return { status: response.status, json };
}

const RefusalDataSchema = z.object({
  httpStatus: z.number(),
  deliveryCode: z.string().nullable(),
});

/** What a tRPC refusal reports: HTTP status, Delivery's code and its words. */
async function refusal(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    const data = RefusalDataSchema.parse(error.data);
    return {
      status: data.httpStatus,
      code: data.deliveryCode,
      message: error.message,
    };
  }
  throw new Error("expected a refusal");
}

/** What a REST refusal reports, in the same shape. */
function restRefusal(answer: { status: number; json: unknown }) {
  const { error } = ApiErrorSchema.parse(answer.json);
  return { status: answer.status, code: error.code, message: error.message };
}

/** A deployment as two separate requests produce it: everything but its identity and times. */
function outcome(value: unknown) {
  const deployment = DeploymentSchema.parse(value);
  return {
    fields: Object.keys(deployment).toSorted(),
    kind: deployment.kind,
    status: deployment.status,
    environmentId: deployment.environmentId,
    versionSetRevisionId: deployment.versionSetRevisionId,
  };
}

let cluster: Awaited<ReturnType<typeof createTestDatabase>>;
let delivery: Delivery;
let fixture: Awaited<ReturnType<typeof seedDelivery>>;
let feed: ReturnType<typeof createChangeListener>;
let app: App;
let writes = true;
let paused: App;

beforeAll(async () => {
  cluster = await createTestDatabase();
  delivery = new Delivery(cluster.database);
  fixture = await seedDelivery(delivery);
  feed = createChangeListener(cluster.url);
  await feed.start();
  app = createHubTestApp(delivery, feed);
  paused = createTestApp(delivery, {
    machineCredentials: [
      {
        token: "test-publisher-credential-32-characters",
        principal: testPublisher,
      },
    ],
    writesEnabled: () => Promise.resolve(writes),
  });
}, 60_000);

afterAll(async () => {
  await feed.stop();
  await cluster.close();
});

async function generation() {
  const environment = await delivery.database.environment.findUniqueOrThrow({
    where: { id: fixture.environment.id },
  });
  return environment.generation;
}

describe("the browser API over tRPC", () => {
  test("every read answers exactly what its REST twin answers", async () => {
    const trpc = trpcFor(app);
    const env = fixture.environment.id;
    const pairs: [string, () => Promise<unknown>][] = [
      ["/identity", () => trpc.identity.query()],
      ["/overview", () => trpc.overview.query()],
      ["/hub", () => trpc.hub.overview.query()],
      ["/hub/grid", () => trpc.hub.grid.query()],
      ["/commits", () => trpc.commits.list.query({})],
      ["/approvals", () => trpc.approvals.list.query()],
      ["/builds", () => trpc.builds.list.query({})],
      [
        `/deployments?environmentId=${encodeURIComponent(env)}`,
        () => trpc.deployments.list.query({ environmentId: env }),
      ],
      [
        `/environments/${encodeURIComponent(env)}`,
        () => trpc.environment.detail.query({ id: env }),
      ],
      [
        `/environments/${encodeURIComponent(env)}/selection`,
        () => trpc.environment.selection.query({ id: env }),
      ],
      [
        `/environments/${encodeURIComponent(env)}/monitor`,
        () => trpc.environment.monitor.query({ id: env }),
      ],
      [
        `/environments/${encodeURIComponent(env)}/rollback-candidates`,
        () => trpc.environment.rollbackCandidates.query({ id: env }),
      ],
      [
        `/environments/${encodeURIComponent(env)}/runtime`,
        () => trpc.integration.runtime.query({ environmentId: env }),
      ],
      [
        `/versions/${encodeURIComponent(fixture.versionSet.id)}`,
        () => trpc.versions.detail.query({ id: fixture.versionSet.id }),
      ],
      [
        `/versions?serviceId=${encodeURIComponent(fixture.environment.serviceId)}`,
        () =>
          trpc.versions.list.query({
            serviceId: fixture.environment.serviceId,
          }),
      ],
    ];
    for (const [path, read] of pairs) {
      const answer = await rest(app, path);
      expect(answer.status, path).toBe(200);
      expect(await read(), path).toEqual(answer.json);
    }
  });

  test("a release request, retry and cancellation do over tRPC what the same REST body does", async () => {
    const trpc = trpcFor(app);
    const request = (requestId: string, expectedGeneration: number) => ({
      requestId,
      environmentId: fixture.environment.id,
      versionSetRevisionId: fixture.versionSet.id,
      expectedGeneration,
      kind: "deploy" as const,
    });
    const viaRest = await rest(app, "/deployments", {
      body: request("rest-release", await generation()),
    });
    expect(viaRest.status).toBe(201);
    const restCanceled = await rest(
      app,
      `/deployments/${encodeURIComponent(DeploymentSchema.parse(viaRest.json).id)}/cancel`,
      { body: {} },
    );
    const viaTrpc = await trpc.deployment.request.mutate(
      request("trpc-release", await generation()),
    );
    const trpcCanceled = await trpc.deployment.cancel.mutate({
      id: viaTrpc.id,
    });
    expect(outcome(viaTrpc)).toEqual(outcome(viaRest.json));
    expect(outcome(trpcCanceled)).toEqual(outcome(restCanceled.json));
    expect(trpcCanceled).toMatchObject({ status: "canceled" });

    const retried = await trpc.deployment.retry.mutate({
      id: viaTrpc.id,
      body: {
        requestId: "trpc-retry",
        expectedGeneration: await generation(),
      },
    });
    expect(retried).toMatchObject({
      status: expect.any(String),
      environmentId: fixture.environment.id,
    });
    await trpc.deployment.cancel.mutate({ id: retried.id });
  });

  test("refusals carry REST's status, Delivery code and message", async () => {
    const trpc = trpcFor(app);
    const missing = "missing-deployment";
    const decision = {
      decision: "approve",
      reason: "Checked",
      override: false,
    } as const;
    const pairs: [() => ReturnType<typeof rest>, () => Promise<unknown>][] = [
      // An empty body: the handler's own validation names the fields.
      [
        () => rest(app, `/deployments/${missing}/approval`, { body: {} }),
        () =>
          trpc.deployment.approve.mutate({
            id: missing,
            body: z.custom<ApprovalV2Request>().parse({}),
          }),
      ],
      [
        () => rest(app, `/deployments/${missing}/approval`, { body: decision }),
        () => trpc.deployment.approve.mutate({ id: missing, body: decision }),
      ],
      [
        () => rest(app, `/deployments/${missing}/plan-approval`, { body: {} }),
        () =>
          trpc.deployment.approvePlan.mutate({
            id: missing,
            body: z.custom<ApproveTofuPlan>().parse({}),
          }),
      ],
      [
        () => rest(app, `/deployments/${missing}`),
        () => trpc.deployment.detail.query({ id: missing }),
      ],
    ];
    for (const [viaRest, viaTrpc] of pairs)
      expect(await refusal(viaTrpc())).toEqual(restRefusal(await viaRest()));
  });
});

describe("the browser API's guards and signals over tRPC", () => {
  test("paused writes refuse a new request over both and still let a cancellation through", async () => {
    const trpc = trpcFor(paused);
    const deployment = await delivery.createDeployment(
      {
        requestId: "paused-cancel",
        environmentId: fixture.environment.id,
        versionSetRevisionId: fixture.versionSet.id,
        expectedGeneration: await generation(),
        kind: "deploy",
      },
      testOperator,
    );
    writes = false;
    try {
      const body = {
        requestId: "paused-request",
        environmentId: fixture.environment.id,
        versionSetRevisionId: fixture.versionSet.id,
        expectedGeneration: await generation(),
        kind: "deploy" as const,
      };
      expect(await refusal(trpc.deployment.request.mutate(body))).toEqual(
        restRefusal(await rest(paused, "/deployments", { body })),
      );
      expect(
        await trpc.deployment.cancel.mutate({ id: deployment.id }),
      ).toMatchObject({ status: "canceled" });
    } finally {
      writes = true;
    }
  });

  test("a credential without a scope is refused alike, and a foreign origin cannot write", async () => {
    const publisher = {
      authorization: "Bearer test-publisher-credential-32-characters",
    };
    const body = {
      requestId: "publisher-request",
      environmentId: fixture.environment.id,
      versionSetRevisionId: fixture.versionSet.id,
      expectedGeneration: 0,
      kind: "deploy" as const,
    };
    expect(
      await refusal(trpcFor(paused, publisher).deployment.request.mutate(body)),
    ).toEqual(
      restRefusal(
        await rest(paused, "/deployments", { body, headers: publisher }),
      ),
    );
    const foreign = {
      "tailscale-user-login": testOperator.id,
      origin: "https://elsewhere.test",
    };
    expect(
      await refusal(
        trpcFor(app, foreign).deployment.cancel.mutate({ id: "x" }),
      ),
    ).toEqual(
      restRefusal(
        await rest(app, "/deployments/x/cancel", {
          body: {},
          headers: foreign,
        }),
      ),
    );
  });

  test("the change feed subscription opens with ready and streams committed changes", async () => {
    const response = await app.request("/trpc/events.changes", {
      headers: browser,
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("subscription body missing");
    const decoder = new TextDecoder();
    let text = "";
    async function readUntil(done: (read: string) => boolean) {
      while (!done(text)) {
        const chunk = await reader?.read();
        if (chunk === undefined || chunk.done) break;
        text += decoder.decode(chunk.value);
      }
    }
    await readUntil((read) => read.includes('"type":"ready"'));
    await delivery.database.$transaction((tx) =>
      audit(tx, testOperator, {
        action: "snapshot.imported",
        entityId: "trpc-feed-event",
        requestId: "trpc-feed-event",
      }),
    );
    await readUntil((read) => read.includes("trpc-feed-event"));
    await reader.cancel();
    expect(text).toContain('"type":"change"');
    expect(text).toContain('"domain":"snapshot"');
  });

  test("metrics count requests per REST route and per tRPC procedure", async () => {
    await rest(app, "/overview");
    await trpcFor(app).overview.query();
    await app.request("/trpc/no.such.procedure", { headers: browser });
    const scrape = await app.request("/metrics");
    const metrics = await scrape.text();
    expect(metrics).toContain("# TYPE delivery_http_requests_total counter");
    expect(metrics).toMatch(
      /delivery_http_requests_total\{method="GET",route="\/api\/v1\/overview",status="200"\} [1-9]/u,
    );
    expect(metrics).toMatch(
      /delivery_http_requests_total\{method="GET",route="\/trpc\/overview",status="200"\} [1-9]/u,
    );
    expect(metrics).toMatch(
      /delivery_http_requests_total\{method="POST",route="\/api\/v1\/deployments\/:id\/approval",status="400"\} [1-9]/u,
    );
    expect(metrics).toContain('route="unmatched"');
    expect(metrics).not.toContain("no.such.procedure");
    expect(metrics).not.toContain("missing-deployment");
  });

  test("extension methods share one bounded metric series", async () => {
    const metered = createTestApp(delivery, {
      machineCredentials: [],
      writesEnabled: () => Promise.resolve(true),
    });
    await metered.request("/healthz", { method: "PROPFIND" });
    await metered.request("/healthz", { method: "REPORT" });
    const scrape = await metered.request("/metrics");
    const metrics = await scrape.text();
    expect(metrics).toContain(
      'delivery_http_requests_total{method="_OTHER",route="unmatched",status="404"} 2',
    );
  });

  test("unexpected tRPC failures reach Delivery's error reporter", async () => {
    const failure = new Error("could not read the write gate");
    const reported: Error[] = [];
    const failing = createTestApp(
      delivery,
      {
        machineCredentials: [],
        writesEnabled: () => Promise.reject(failure),
      },
      undefined,
      { reportError: (error) => reported.push(error) },
    );
    const result = await refusal(
      trpcFor(failing).deployment.cancel.mutate({ id: "missing" }),
    );
    expect(result).toEqual({
      status: 500,
      code: "INTERNAL",
      message: "Delivery request failed",
    });
    expect(reported).toEqual([failure]);
  });

  test("transient database tRPC failures answer 503 UNAVAILABLE without Sentry and increment metrics", async () => {
    const failure = new Error("timeout exceeded when trying to connect");
    const reported: Error[] = [];
    const warnings: string[] = [];
    const failing = createTestApp(
      delivery,
      {
        machineCredentials: [],
        writesEnabled: () => Promise.reject(failure),
      },
      undefined,
      { reportError: (error) => reported.push(error) },
    );
    const originalWarn = console.warn;
    console.warn = (line: string) => warnings.push(line);
    try {
      const result = await refusal(
        trpcFor(failing).deployment.cancel.mutate({ id: "missing" }),
      );
      expect(result).toEqual({
        status: 503,
        code: "UNAVAILABLE",
        message: "Delivery's database was unavailable; retry the request",
      });
    } finally {
      console.warn = originalWarn;
    }
    expect(reported).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0] ?? "")).toMatchObject({
      message: "delivery_transient_database_failure",
      reason: "pool_timeout",
      route: "/trpc/deployment.cancel",
    });
    const metricsResponse = await failing.request("/metrics");
    const metrics = await metricsResponse.text();
    expect(metrics).toContain(
      'delivery_transient_database_failures_total{reason="pool_timeout"} 1',
    );
  });
});
