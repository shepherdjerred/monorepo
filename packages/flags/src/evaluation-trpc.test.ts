import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import type {
  FlagsEvaluateInput,
  FlagsEvaluationRouter,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import type { AnyTRPCRouter } from "@trpc/server";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createFlagsEvaluationApp } from "./app.ts";
import { createFlagsApp } from "./app.test-support.ts";
import { createFlagsMetrics } from "./metrics.ts";
import { FlagStore } from "./store.ts";
import type { AppRouter } from "./trpc-contract.ts";
import { createFlagsUsageTracker } from "./usage.ts";

const auth = {
  machineToken: "machine-secret",
  operatorLogins: ["operator@example.com"],
  trustedProxyAddresses: ["100.64.0.1"],
  publicOrigin: "https://flags.example.test",
};

const RestErrorSchema = z.object({ error: z.string() });

type Requester = (input: string, init?: RequestInit) => Promise<Response>;

function clientOf<TRouter extends AnyTRPCRouter>(
  request: Requester,
  headers: Record<string, string> = {},
) {
  const link = httpLink({
    url: "http://flags.test/trpc",
    headers,
    fetch: async (url, init) =>
      request(url instanceof Request ? url.url : url.toString(), {
        ...(init?.method === undefined ? {} : { method: init.method }),
        ...(init?.headers === undefined
          ? {}
          : { headers: new Headers(init.headers) }),
      }),
  });
  return createTRPCClient({ router: routerType<TRouter>(), links: [link] });
}

function evaluationHarness() {
  const store = FlagStore.open(":memory:");
  store.seedFromInventory({ kind: "system", id: "seed" });
  const metrics = createFlagsMetrics(store);
  const usage = createFlagsUsageTracker();
  const app = createFlagsEvaluationApp({ store, metrics, usage });
  const request: Requester = async (input, init) =>
    app.request(new Request(new URL(input, "http://flags.test"), init));
  return {
    store,
    metrics,
    usage,
    request,
    trpc: clientOf<FlagsEvaluationRouter>(request),
  };
}

async function errorOf(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    const data: unknown = error.data;
    const status =
      typeof data === "object" && data !== null && "httpStatus" in data
        ? data.httpStatus
        : undefined;
    return { status, message: error.message };
  }
  throw new Error("expected the call to fail");
}

/** A context for every boolean rollout constraint, so rollouts are exercised. */
function contextsFor(
  flags: readonly {
    type: string;
    rollouts?: readonly {
      constraints: readonly { property: string; value: string }[];
    }[];
  }[],
): Record<string, string>[] {
  const contexts: Record<string, string>[] = [{}];
  for (const flag of flags) {
    for (const rollout of flag.rollouts ?? []) {
      contexts.push(
        Object.fromEntries(
          rollout.constraints.map((constraint) => [
            constraint.property,
            constraint.value,
          ]),
        ),
      );
    }
  }
  return contexts;
}

/** REST `POST /v1/evaluate` and tRPC `evaluation.evaluate` answer alike. */
async function expectEvaluateParity(
  harness: ReturnType<typeof evaluationHarness>,
  body: FlagsEvaluateInput,
): Promise<number> {
  const rest = await harness.request("/v1/evaluate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const restBody: unknown = await rest.json();
  if (rest.status === 200) {
    expect(await harness.trpc.evaluation.evaluate.query(body)).toEqual(
      restBody,
    );
    return rest.status;
  }
  // A variant flag: REST's 400 is tRPC's BAD_REQUEST, same message.
  expect(await errorOf(harness.trpc.evaluation.evaluate.query(body))).toEqual({
    status: rest.status,
    message: RestErrorSchema.parse(restBody).error,
  });
  return rest.status;
}

describe("evaluation listener: tRPC beside REST", () => {
  test("snapshot parity for every seeded deployment, full and conditional", async () => {
    const { store, request, trpc } = evaluationHarness();
    const deployments = store.list();
    expect(deployments.length).toBeGreaterThan(0);
    for (const { id } of deployments) {
      const [catalog, stage] = id.split("/");
      const path = `/v1/deployments/${String(catalog)}/${String(stage)}/snapshot`;
      const rest = await request(path);
      expect(rest.status).toBe(200);
      const restBody: unknown = await rest.json();
      const viaTrpc = await trpc.evaluation.snapshot.query({ deployment: id });
      expect(viaTrpc.kind).toBe("snapshot");
      const { kind: _kind, ...document } = viaTrpc;
      expect(document).toEqual(restBody);
      expect(rest.headers.get("etag")).toBe(`"${String(viaTrpc.revision)}"`);

      const restCached = await request(path, {
        headers: { "if-none-match": rest.headers.get("etag") ?? "" },
      });
      expect(restCached.status).toBe(304);
      await expect(
        trpc.evaluation.snapshot.query({
          deployment: id,
          knownRevision: viaTrpc.revision,
        }),
      ).resolves.toEqual({ kind: "not-modified", revision: viaTrpc.revision });
    }
  });

  test("evaluate parity for every boolean flag, rollout context, and refusal", async () => {
    const harness = evaluationHarness();
    const bodies = harness.store.list().flatMap(({ id }) => {
      const document = harness.store.document(id);
      if (document === undefined) throw new Error(`${id} missing`);
      const contexts = contextsFor(document.flags);
      return document.flags.flatMap((flag) =>
        contexts.map((context) => ({ deployment: id, key: flag.key, context })),
      );
    });
    expect(bodies.length).toBeGreaterThan(50);
    const statuses = new Set<number>();
    for (const body of bodies) {
      statuses.add(await expectEvaluateParity(harness, body));
    }
    // Both answers and the variant refusal were compared.
    expect([...statuses].toSorted((a, b) => a - b)).toEqual([200, 400]);
  });

  test("refusals match REST: unknown deployment, missing flag, credentials, bad input", async () => {
    const { request, trpc } = evaluationHarness();

    const unknown = await request("/v1/deployments/nope/prod/snapshot");
    expect(unknown.status).toBe(404);
    await expect(
      errorOf(trpc.evaluation.snapshot.query({ deployment: "nope/prod" })),
    ).resolves.toEqual({ status: 404, message: "unknown deployment" });

    const missing = { deployment: "scout/prod", key: "no-such-flag" };
    const restMissing = await request("/v1/evaluate", {
      method: "POST",
      body: JSON.stringify(missing),
    });
    expect(restMissing.status).toBe(404);
    expect(await restMissing.json()).toEqual({ error: "FLAG_NOT_FOUND" });
    await expect(
      errorOf(trpc.evaluation.evaluate.query(missing)),
    ).resolves.toEqual({ status: 404, message: "FLAG_NOT_FOUND" });

    const credentialed = clientOf<FlagsEvaluationRouter>(request, {
      authorization: "Bearer machine-secret",
    });
    const restCredentialed = await request(
      "/v1/deployments/scout/prod/snapshot",
      { headers: { authorization: "Bearer machine-secret" } },
    );
    expect(restCredentialed.status).toBe(401);
    await expect(
      errorOf(
        credentialed.evaluation.snapshot.query({ deployment: "scout/prod" }),
      ),
    ).resolves.toEqual({
      status: 401,
      message: "evaluation does not accept credentials",
    });
    await expect(
      errorOf(credentialed.evaluation.evaluate.query(missing)),
    ).resolves.toMatchObject({ status: 401 });

    await expect(
      errorOf(trpc.evaluation.snapshot.query({ deployment: "scout" })),
    ).resolves.toMatchObject({ status: 400 });
  });

  test("records consumer usage the same way on both surfaces", async () => {
    const { request, trpc, usage } = evaluationHarness();
    await request("/v1/deployments/scout/prod/snapshot");
    await request("/v1/deployments/scout/prod/snapshot", {
      headers: { "if-none-match": '"1"' },
    });
    const first = await trpc.evaluation.snapshot.query({
      deployment: "scout/prod",
    });
    await trpc.evaluation.snapshot.query({
      deployment: "scout/prod",
      knownRevision: first.revision,
    });
    expect(usage.fetches("scout/prod")).toMatchObject({
      fetches200: 2,
      fetches304: 2,
    });

    const body = { deployment: "scout/prod", key: "dares_enabled" };
    await request("/v1/evaluate", {
      method: "POST",
      body: JSON.stringify(body),
    });
    await trpc.evaluation.evaluate.query(body);
    expect(usage.evaluations()).toEqual([
      expect.objectContaining({ ...body, count: 2 }),
    ]);
  });

  test("counts REST and tRPC calls apart", async () => {
    const { metrics, request, trpc } = evaluationHarness();
    await request("/v1/deployments/scout/prod/snapshot");
    const read = await trpc.evaluation.snapshot.query({
      deployment: "scout/prod",
    });
    await trpc.evaluation.snapshot.query({
      deployment: "scout/prod",
      knownRevision: read.revision,
    });
    await errorOf(trpc.evaluation.snapshot.query({ deployment: "nope/prod" }));
    await trpc.evaluation.evaluate.query({
      deployment: "scout/prod",
      key: "dares_enabled",
    });
    const text = await metrics.registry.metrics();
    const lines = text
      .split("\n")
      .filter((line) => line.startsWith("flags_http_requests_total{"));
    expect(lines).toEqual(
      expect.arrayContaining([
        'flags_http_requests_total{surface="evaluation",api="rest",route="snapshot",status="200",service="flags"} 1',
        'flags_http_requests_total{surface="evaluation",api="trpc",route="snapshot",status="200",service="flags"} 2',
        'flags_http_requests_total{surface="evaluation",api="trpc",route="snapshot",status="404",service="flags"} 1',
        'flags_http_requests_total{surface="evaluation",api="trpc",route="evaluate",status="200",service="flags"} 1',
      ]),
    );
    expect(lines).toHaveLength(4);
  });
});

function managementHarness() {
  const store = FlagStore.open(":memory:");
  store.seedFromInventory({ kind: "system", id: "seed" });
  const metrics = createFlagsMetrics(store);
  const app = createFlagsApp({ store, auth, metrics });
  return { app, metrics };
}

describe("management listener: evaluation.snapshot for the repo worker", () => {
  test("is credentialless and matches REST on the same listener", async () => {
    const { app, metrics } = managementHarness();
    const anonymous = clientOf<AppRouter>(app.request);
    const rest = await app.request("/v1/deployments/delivery/prod/snapshot");
    expect(rest.status).toBe(200);
    const viaTrpc = await anonymous.evaluation.snapshot.query({
      deployment: "delivery/prod",
    });
    const { kind: _kind, ...document } = viaTrpc;
    expect(document).toEqual(await rest.json());

    // Management procedures still need an operator or the machine token.
    await expect(errorOf(anonymous.diff.query())).resolves.toMatchObject({
      status: 401,
    });

    const machine = clientOf<AppRouter>(app.request, {
      authorization: "Bearer machine-secret",
    });
    await expect(
      errorOf(
        machine.evaluation.snapshot.query({ deployment: "delivery/prod" }),
      ),
    ).resolves.toEqual({
      status: 401,
      message: "evaluation does not accept credentials",
    });
    await expect(machine.diff.query()).resolves.toMatchObject({
      deployments: expect.any(Array),
    });

    const text = await metrics.registry.metrics();
    expect(text).toContain(
      'flags_http_requests_total{surface="management",api="trpc",route="snapshot",status="200",service="flags"} 1',
    );
    expect(text).toContain(
      'flags_http_requests_total{surface="management",api="trpc",route="snapshot",status="401",service="flags"} 1',
    );
    expect(text).toContain(
      'flags_http_requests_total{surface="management",api="rest",route="snapshot",status="200",service="flags"} 1',
    );
  });
});
