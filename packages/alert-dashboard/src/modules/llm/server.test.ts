import type { ArchiveConfig } from "@shepherdjerred/llm-observability";
import type { OtlpTrace } from "@shepherdjerred/ops-clients/tempo-trace.ts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { mountModules } from "#server/platform/module";
import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";

import { createFixtureLlmServerModule } from "./fixtures.ts";
import { FIXTURE_LLM_TRACE_IDS } from "./fixtures-tempo.ts";
import {
  CreateVirtualKeyResponseSchema,
  ModelAliasSchema,
  OpenAiComplimentarySchema,
  QuotaSnapshotSchema,
  ToggleKeyResponseSchema,
  TraceArchiveRowSchema,
  TracePayloadHydrationSchema,
  VirtualKeyRecordSchema,
} from "./schema.ts";
import {
  createLlmGatewayServerModule,
  resolveLlmGatewayUpstreamConfig,
} from "./server.ts";
import type {
  LlmArchiveReaderFn,
  LlmGatewayServerConfig,
  LlmTempoPort,
} from "./server-payload.ts";

const KEY_UUID = "11111111-1111-4111-8111-111111111101";
const TRACE_ID = "0123456789abcdef0123456789abcdef";
const TS = "2026-12-16T06:00:00Z";

const TEST_ARCHIVE: ArchiveConfig = {
  bucket: "llm-archive",
  prefix: "llm-archive/v1",
  region: "us-east-1",
  endpoint: "http://seaweedfs.local:8333",
  accessKeyId: "ak",
  secretAccessKey: "sk",
  forcePathStyle: true,
};

async function reqStatus(
  app: Hono,
  path: string,
  init?: RequestInit,
): Promise<number> {
  const res = await app.request(path, init);
  return res.status;
}

async function reqJson(
  app: Hono,
  path: string,
  init?: RequestInit,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const res = await app.request(path, init);
  const body: unknown = await res.json();
  return { status: res.status, body };
}

function makeSampleTraceRow(traceId = TRACE_ID) {
  return {
    trace_id: traceId,
    span_id: "1000000000000001",
    parent_span_id: null,
    billing_mode: "subscription" as const,
    provider: "anthropic" as const,
    model: "claude-sonnet-4-5",
    caller: "hermes",
    host: "macbook",
    session_id: "sess-1",
    subject_kind: "agent_key",
    subject_id: "hermes:macbook",
    archive_bucket: "llm-archive",
    archive_key: `llm-archive/v1/2026/12/16/${traceId}/1000000000000001.json.gz`,
    sha256: "a".repeat(64),
    compressed_bytes: 400,
    uncompressed_bytes: 1200,
    input_tokens: 500,
    output_tokens: 100,
    cost_usd: 0,
    status_code: 200,
    started_at: TS,
  };
}

function makeSampleOtlpTrace(traceId = TRACE_ID): OtlpTrace {
  return {
    traceId,
    spans: [
      {
        traceId,
        spanId: "1000000000000001",
        parentSpanId: null,
        name: "gen_ai.chat",
        startTimeUnixNano: "1797400800000000000",
        endTimeUnixNano: "1797400801000000000",
        status: "ok",
        statusMessage: null,
        serviceName: "llm-gateway",
        scopeName: "llm-gateway",
        attributes: { "gen_ai.system": "anthropic" },
        resourceAttributes: { "service.name": "llm-gateway" },
        events: [],
      },
    ],
  };
}

function makeFixture(options?: {
  readonly authStatus?: 401 | 403 | null;
  readonly handler?: (
    url: URL,
    init: RequestInit,
  ) => Promise<Response> | Response;
  readonly archive?: ArchiveConfig | null;
  readonly archiveReader?: LlmArchiveReaderFn;
  readonly tempo?: LlmTempoPort | null;
  readonly openAiComplimentaryTokens?: () => Promise<number | null>;
}) {
  const forward = vi.fn<NonNullable<HubProxyUpstreamConfig["fetch"]>>(
    (url, init) => {
      if (options?.handler !== undefined) {
        return Promise.resolve(options.handler(url, init));
      }
      return Promise.resolve(Response.json([]));
    },
  );
  const authStatus = options?.authStatus ?? null;
  const config: LlmGatewayServerConfig = {
    origin: "http://llm-gateway.llm.svc:7490",
    token: "llm-gateway-admin-token-32-chars!",
    authorize: () =>
      Promise.resolve(
        authStatus === null
          ? null
          : {
              status: authStatus,
              error:
                authStatus === 401
                  ? "missing operator identity"
                  : "operator identity is not authorized",
            },
      ),
    fetch: Object.assign(forward, {
      preconnect: globalThis.fetch.preconnect,
    }),
    archive: options?.archive,
    archiveReader: options?.archiveReader,
    tempo: options?.tempo,
    openAiComplimentaryTokens: options?.openAiComplimentaryTokens,
  };
  const app = new Hono();
  app.get("/readyz", (context) => context.json({ status: "ok" }));
  mountModules(app, [createLlmGatewayServerModule(config)]);
  return { app, forward };
}

describe("resolveLlmGatewayUpstreamConfig", () => {
  it("resolves LLM_GATEWAY_* settings and falls back identity/logins to AGENTS_*", () => {
    expect(
      resolveLlmGatewayUpstreamConfig({
        LLM_GATEWAY_URL: "http://llm-gateway.llm.svc:7490",
        LLM_GATEWAY_ADMIN_TOKEN: "t".repeat(32),
        LLM_GATEWAY_INGRESS_IDENTITY_DIR: "/var/run/llm",
        LLM_GATEWAY_OPERATOR_LOGINS: "jerred@example.com, ops@example.com",
      }),
    ).toEqual({
      origin: "http://llm-gateway.llm.svc:7490",
      token: "t".repeat(32),
      identityDirectory: "/var/run/llm",
      operatorLogins: ["jerred@example.com", "ops@example.com"],
    });

    expect(
      resolveLlmGatewayUpstreamConfig({
        LLM_GATEWAY_URL: "http://llm-gateway.llm.svc:7490",
        LLM_GATEWAY_ADMIN_TOKEN: "t".repeat(32),
        AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
        AGENTS_OPERATOR_LOGINS: "jerred@example.com",
      }),
    ).toEqual({
      origin: "http://llm-gateway.llm.svc:7490",
      token: "t".repeat(32),
      identityDirectory: "/var/run/agents",
      operatorLogins: ["jerred@example.com"],
    });

    expect(
      resolveLlmGatewayUpstreamConfig({
        AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
        AGENTS_OPERATOR_LOGINS: "jerred@example.com",
      }),
    ).toBeNull();
  });
});

describe("LLM Gateway Hub server module auth, readiness, and errors", () => {
  it("returns 503 when unconfigured while keeping core readyz healthy", async () => {
    const app = new Hono();
    app.get("/readyz", (context) => context.json({ status: "ok" }));
    mountModules(app, [createLlmGatewayServerModule(null)]);

    expect(await reqStatus(app, "/api/llm/keys")).toBe(503);
    expect(
      await reqStatus(app, "/api/llm/keys", {
        method: "POST",
        body: JSON.stringify({}),
      }),
    ).toBe(503);
    expect(await reqStatus(app, "/readyz/llm")).toBe(503);
    expect(await reqStatus(app, "/readyz")).toBe(200);
  });

  it("enforces 401 and 403 authorization before touching upstream", async () => {
    const unauth = makeFixture({ authStatus: 401 });
    const unauthRes = await unauth.app.request("/api/llm/keys");
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("no-store");
    expect(unauth.forward).not.toHaveBeenCalled();

    const forbidden = makeFixture({ authStatus: 403 });
    const forbiddenStatus = await reqStatus(forbidden.app, "/api/llm/aliases", {
      method: "POST",
      body: JSON.stringify({
        alias: "smart",
        target_provider: "anthropic",
        target_model: "claude-sonnet-4-5",
      }),
    });
    expect(forbiddenStatus).toBe(403);
    expect(forbidden.forward).not.toHaveBeenCalled();
  });

  it("rejects unallowlisted paths and methods with 404", async () => {
    const { app, forward } = makeFixture();
    expect(await reqStatus(app, "/api/llm/admin/v1/keys")).toBe(404);
    expect(await reqStatus(app, "/api/llm/keys", { method: "DELETE" })).toBe(
      404,
    );
    expect(await reqStatus(app, "/api/llm/quotas", { method: "POST" })).toBe(
      404,
    );
    expect(forward).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid JSON, bodies, and path params", async () => {
    const { app, forward } = makeFixture();
    const cases: readonly (readonly [string, RequestInit?])[] = [
      ["/api/llm/keys", { method: "POST", body: "{not-json" }],
      ["/api/llm/keys", { method: "POST", body: JSON.stringify({ name: "" }) }],
      ["/api/llm/keys/not-a-uuid/toggle", { method: "POST" }],
      [
        `/api/llm/keys/${KEY_UUID}/toggle`,
        { method: "POST", body: JSON.stringify({ enabled: "yes" }) },
      ],
      [
        "/api/llm/budgets",
        {
          method: "POST",
          body: JSON.stringify({
            virtual_key_id: KEY_UUID,
            period: "daily",
            hard_limit_usd: -5,
          }),
        },
      ],
      [
        "/api/llm/budgets",
        {
          method: "POST",
          body: JSON.stringify({
            virtual_key_id: KEY_UUID,
            period: "daily",
            soft_limit_usd: 25,
            hard_limit_usd: 10,
          }),
        },
      ],
      ["/api/llm/aliases/bad$slug", { method: "DELETE" }],
      ["/api/llm/traces/bad!/payload"],
    ];
    for (const [path, init] of cases) {
      expect(await reqStatus(app, path, init)).toBe(400);
    }
    expect(forward).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid query parameters", async () => {
    const { app, forward } = makeFixture();
    const paths = [
      "/api/llm/budgets?key_id=bad",
      "/api/llm/traces?limit=0",
      "/api/llm/traces?provider=unknown",
      "/api/llm/spend?since=not-iso",
      "/api/llm/spend/daily?until=yesterday",
      `/api/llm/traces/${TRACE_ID}/payload?archive_key=../secret`,
    ];
    for (const path of paths) {
      expect(await reqStatus(app, path)).toBe(400);
    }
    expect(forward).not.toHaveBeenCalled();
  });

  it("rejects POST/PUT bodies larger than 64KB with 413", async () => {
    const { app, forward } = makeFixture();
    const oversized = JSON.stringify({
      alias: "big",
      target_provider: "openai",
      target_model: "a".repeat(70 * 1024),
    });
    expect(
      await reqStatus(app, "/api/llm/aliases", {
        method: "POST",
        body: oversized,
      }),
    ).toBe(413);
    expect(forward).not.toHaveBeenCalled();
  });

  it("maps non-JSON/HTML, 500, and network failures to 502 and reports readiness", async () => {
    const htmlUpstream = makeFixture({
      handler: (url) =>
        url.pathname === "/healthz"
          ? Response.json({ status: "ok" })
          : new Response("<html>error</html>", {
              headers: { "content-type": "text/html" },
            }),
    });
    expect(await reqStatus(htmlUpstream.app, "/readyz/llm")).toBe(200);
    const htmlRes = await reqJson(htmlUpstream.app, "/api/llm/keys");
    expect(htmlRes.status).toBe(502);
    expect(htmlRes.body).toEqual({
      error: "LLM Gateway is currently unavailable",
    });

    const failingUpstream = makeFixture({
      handler: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });
    expect(await reqStatus(failingUpstream.app, "/readyz/llm")).toBe(503);
    expect(await reqStatus(failingUpstream.app, "/api/llm/quotas")).toBe(502);

    const status500Upstream = makeFixture({
      handler: () => Response.json({ error: "db crashed" }, { status: 500 }),
    });
    expect(await reqStatus(status500Upstream.app, "/api/llm/priorities")).toBe(
      502,
    );
  });
});

function echoFixture() {
  return makeFixture({
    handler: (url, init) => {
      if (url.pathname === "/admin/v1/keys" && init.method === "POST") {
        return Response.json({ created: true }, { status: 201 });
      }
      return Response.json({
        path: url.pathname,
        search: url.search,
        method: init.method ?? "GET",
      });
    },
  });
}

describe("LLM Gateway Hub server module route forwarding", () => {
  it("forwards keys GET/POST/toggle with bearer auth and strips browser credentials", async () => {
    const { app, forward } = echoFixture();
    const keysGet = await app.request("/api/llm/keys", {
      headers: {
        authorization: "Bearer browser-token",
        cookie: "session=abc",
      },
    });
    expect(keysGet.status).toBe(200);
    expect(keysGet.headers.get("cache-control")).toBe("no-store");
    expect(keysGet.headers.get("x-content-type-options")).toBe("nosniff");
    expect(forward).toHaveBeenLastCalledWith(
      new URL("http://llm-gateway.llm.svc:7490/admin/v1/keys"),
      expect.objectContaining({
        method: "GET",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: "Bearer llm-gateway-admin-token-32-chars!",
        },
      }),
    );

    expect(
      await reqStatus(app, "/api/llm/keys", {
        method: "POST",
        body: JSON.stringify({
          name: "hermes",
          workload: "agent",
          owner: "jerred",
          allowed_providers: ["anthropic"],
          allowed_models: ["claude-sonnet-4-5"],
          rpm_limit: 60,
          tpm_limit: 100_000,
        }),
      }),
    ).toBe(201);
    expect(
      await reqStatus(app, `/api/llm/keys/${KEY_UUID}/toggle`, {
        method: "POST",
      }),
    ).toBe(200);
    expect(
      await reqStatus(app, `/api/llm/keys/${KEY_UUID}/toggle`, {
        method: "POST",
        body: JSON.stringify({ enabled: false }),
      }),
    ).toBe(200);
  });

  it("forwards budgets, aliases, kill-switches, quotas, priorities, traces, and spend", async () => {
    const { app, forward } = echoFixture();

    expect(await reqStatus(app, `/api/llm/budgets?key_id=${KEY_UUID}`)).toBe(
      200,
    );
    expect(forward.mock.calls.at(-1)?.[0].toString()).toBe(
      `http://llm-gateway.llm.svc:7490/admin/v1/budgets?key_id=${KEY_UUID}`,
    );

    expect(
      await reqStatus(app, "/api/llm/budgets", {
        method: "PUT",
        body: JSON.stringify({
          virtual_key_id: KEY_UUID,
          period: "daily",
          soft_limit_usd: 2,
          hard_limit_usd: 10,
        }),
      }),
    ).toBe(200);
    expect(forward.mock.calls.at(-1)?.[1]?.method).toBe("POST");

    expect(await reqStatus(app, "/api/llm/aliases")).toBe(200);
    expect(
      await reqStatus(app, "/api/llm/aliases", {
        method: "PUT",
        body: JSON.stringify({
          alias: "smart",
          target_provider: "anthropic",
          target_model: "claude-sonnet-4-5",
        }),
      }),
    ).toBe(200);
    expect(
      await reqStatus(app, "/api/llm/aliases/smart", { method: "DELETE" }),
    ).toBe(200);

    expect(await reqStatus(app, "/api/llm/kill-switches")).toBe(200);
    expect(
      await reqStatus(app, "/api/llm/kill-switches", {
        method: "POST",
        body: JSON.stringify({
          scope: "provider",
          target: "groq",
          reason: "outage",
          active: true,
        }),
      }),
    ).toBe(200);

    expect(await reqStatus(app, "/api/llm/quotas")).toBe(200);
    expect(await reqStatus(app, "/api/llm/priorities")).toBe(200);
    expect(
      await reqStatus(app, "/api/llm/priorities", {
        method: "PUT",
        body: JSON.stringify({ provider: "anthropic", priority: 1 }),
      }),
    ).toBe(200);

    expect(
      await reqStatus(
        app,
        "/api/llm/traces?limit=25&provider=openai&billing_mode=api&caller=hermes&session_id=s1",
      ),
    ).toBe(200);
    expect(forward.mock.calls.at(-1)?.[0].toString()).toBe(
      "http://llm-gateway.llm.svc:7490/admin/v1/traces?provider=openai&billing_mode=api&caller=hermes&limit=25&session_id=s1",
    );

    expect(
      await reqStatus(
        app,
        `/api/llm/spend?since=${encodeURIComponent("2026-12-16T00:00:00Z")}`,
      ),
    ).toBe(200);
    expect(forward.mock.calls.at(-1)?.[0].toString()).toBe(
      "http://llm-gateway.llm.svc:7490/admin/v1/spend?since=2026-12-16T00%3A00%3A00Z",
    );

    expect(
      await reqStatus(
        app,
        `/api/llm/spend/daily?since=${encodeURIComponent("2026-11-16T00:00:00Z")}&until=${encodeURIComponent("2026-12-16T00:00:00Z")}`,
      ),
    ).toBe(200);
    expect(forward.mock.calls.at(-1)?.[0].toString()).toBe(
      "http://llm-gateway.llm.svc:7490/admin/v1/spend/daily?since=2026-11-16T00%3A00%3A00Z&until=2026-12-16T00%3A00%3A00Z",
    );
  });
});

describe("LLM Gateway Hub finance", () => {
  it("authorizes balance reads and validates operator writes before forwarding", async () => {
    const route = "/api/llm/finance/balance-snapshots";
    const denied = makeFixture({ authStatus: 403 });
    expect(await reqStatus(denied.app, route)).toBe(403);
    expect(await reqStatus(denied.app, route, { method: "POST" })).toBe(403);
    expect(denied.forward).not.toHaveBeenCalled();

    const { app, forward } = makeFixture();
    expect(await reqStatus(app, route)).toBe(200);
    expect(forward.mock.calls.at(-1)?.[0].pathname).toBe(
      "/admin/v1/finance/balance-snapshots",
    );
    const observation = {
      provider: "openai",
      account_id: "org-fixture",
      observed_at: "2026-12-28T10:00:00Z",
      balance_usd: 0,
      source: "statement",
      through_date: "2026-12-27",
    };
    const submit = (source: string) =>
      reqStatus(app, route, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...observation, source }),
      });
    expect(await submit("provider_api")).toBe(400);
    expect(forward).toHaveBeenCalledTimes(1);
    expect(await submit("statement")).toBe(200);
    expect(
      await new Response(forward.mock.calls.at(-1)?.[1].body).json(),
    ).toEqual(observation);
  });

  it("proxies the credit ledger summary after authorization", async () => {
    const summary = { since: "2026-12-01", until: "2026-12-16", providers: [] };
    const { app, forward } = makeFixture({
      handler: () => Response.json(summary),
    });
    const response = await reqJson(app, "/api/llm/finance/summary");

    expect(response.status).toBe(200);
    expect(response.body).toEqual(summary);
    expect(forward.mock.calls.at(-1)?.[0].pathname).toBe(
      "/admin/v1/finance/summary",
    );

    const forbidden = makeFixture({ authStatus: 403 });
    expect(await reqStatus(forbidden.app, "/api/llm/finance/summary")).toBe(
      403,
    );
    expect(forbidden.forward).not.toHaveBeenCalled();
  });

  it.each([0, 9_440_000, null])(
    "returns the observed token count %s",
    async (tokens) => {
      const openAiComplimentaryTokens = vi.fn(() => Promise.resolve(tokens));
      const { app, forward } = makeFixture({ openAiComplimentaryTokens });
      const response = await app.request(
        "/api/llm/finance/openai-complimentary",
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(OpenAiComplimentarySchema.parse(await response.json())).toEqual({
        tokens,
      });
      expect(openAiComplimentaryTokens).toHaveBeenCalledOnce();
      expect(forward).not.toHaveBeenCalled();
    },
  );

  it("preserves authorization and distinguishes an unavailable feed", async () => {
    const route = "/api/llm/finance/openai-complimentary";
    const openAiComplimentaryTokens = vi.fn(() =>
      Promise.reject(new Error("Prometheus timed out")),
    );
    const unauthorized = makeFixture({
      authStatus: 401,
      openAiComplimentaryTokens,
    });
    expect(await reqStatus(unauthorized.app, route)).toBe(401);
    expect(openAiComplimentaryTokens).not.toHaveBeenCalled();

    const missing = makeFixture();
    expect(await reqStatus(missing.app, route)).toBe(503);

    const unavailable = makeFixture({ openAiComplimentaryTokens });
    expect(await reqJson(unavailable.app, route)).toEqual({
      status: 502,
      body: { error: "OpenAI complimentary usage is currently unavailable" },
    });
  });
});

describe("LLM Gateway Hub trace payload hydration", () => {
  it("hydrates both archive and tempo when both are present", async () => {
    const sampleRow = makeSampleTraceRow();
    const otlpTrace = makeSampleOtlpTrace();
    const { app } = makeFixture({
      handler: () => Response.json([sampleRow]),
      archive: TEST_ARCHIVE,
      archiveReader: (_cfg, key) =>
        Promise.resolve(
          key === sampleRow.archive_key
            ? JSON.stringify({
                requestHeaders: { authorization: "[REDACTED]" },
                requestBody: { messages: [{ role: "user", content: "hi" }] },
              })
            : undefined,
        ),
      tempo: {
        getTrace: (id) => Promise.resolve(id === TRACE_ID ? otlpTrace : null),
      },
    });

    const res = await reqJson(app, `/api/llm/traces/${TRACE_ID}/payload`);
    expect(res.status).toBe(200);
    const parsed = TracePayloadHydrationSchema.parse(res.body);
    expect(parsed.source).toBe("both");
    expect(parsed.archive_object).toEqual({
      requestHeaders: { authorization: "[REDACTED]" },
      requestBody: { messages: [{ role: "user", content: "hi" }] },
    });
    expect(parsed.tempo_trace).toEqual(otlpTrace);
    expect(parsed.summary?.trace_id).toBe(TRACE_ID);
  });

  it("supports ?archive_key= override, tempo-only hydration, and 404 when absent", async () => {
    const otlpTrace = makeSampleOtlpTrace();
    const archiveOnly = makeFixture({
      handler: () => Response.json([]),
      archive: TEST_ARCHIVE,
      archiveReader: (_cfg, key) =>
        Promise.resolve(
          key === "custom/key.json.gz"
            ? JSON.stringify({ fromOverride: true })
            : undefined,
        ),
      tempo: null,
    });
    const overrideRes = await reqJson(
      archiveOnly.app,
      `/api/llm/traces/${TRACE_ID}/payload?archive_key=custom%2Fkey.json.gz`,
    );
    expect(overrideRes.status).toBe(200);
    const overrideParsed = TracePayloadHydrationSchema.parse(overrideRes.body);
    expect(overrideParsed.source).toBe("archive");
    expect(overrideParsed.archive_object).toEqual({ fromOverride: true });
    expect(overrideParsed.summary).toBeNull();

    const tempoOnly = makeFixture({
      handler: () => Response.json([]),
      archive: null,
      tempo: { getTrace: () => Promise.resolve(otlpTrace) },
    });
    const tempoRes = await reqJson(
      tempoOnly.app,
      `/api/llm/traces/${TRACE_ID}/payload`,
    );
    expect(tempoRes.status).toBe(200);
    expect(TracePayloadHydrationSchema.parse(tempoRes.body).source).toBe(
      "tempo",
    );

    const missing = makeFixture({
      handler: () => Response.json([]),
      archive: TEST_ARCHIVE,
      archiveReader: () => Promise.resolve(undefined),
      tempo: { getTrace: () => Promise.resolve(null) },
    });
    expect(
      await reqStatus(missing.app, `/api/llm/traces/${TRACE_ID}/payload`),
    ).toBe(404);
  });

  it("returns source 'none' for summary-only traces, looked up by ID", async () => {
    const sampleRow = makeSampleTraceRow();
    const { app, forward } = makeFixture({
      handler: () => Response.json([sampleRow]),
      archive: TEST_ARCHIVE,
      archiveReader: () => Promise.resolve(undefined),
      tempo: { getTrace: () => Promise.resolve(null) },
    });

    const res = await reqJson(app, `/api/llm/traces/${TRACE_ID}/payload`);
    expect(res.status).toBe(200);
    const parsed = TracePayloadHydrationSchema.parse(res.body);
    expect(parsed.source).toBe("none");
    expect(parsed.archive_object).toBeNull();
    expect(parsed.tempo_trace).toBeNull();
    expect(parsed.summary?.trace_id).toBe(TRACE_ID);
    expect(forward.mock.calls.map(([url]) => url.pathname)).toEqual([
      `/admin/v1/traces/${TRACE_ID}`,
    ]);
  });

  it.each([
    { headers: { "x-truncated": "true" }, cut: true },
    { headers: {}, cut: false },
  ])(
    "never shows another request for the wanted one: $headers",
    async ({ headers, cut }) => {
      const first = makeSampleTraceRow();
      const rows = [
        first,
        { ...first, span_id: "2", archive_key: "2.json.gz" },
      ];
      const { app } = makeFixture({
        handler: () => Response.json(rows, { headers }),
        archive: TEST_ARCHIVE,
        archiveReader: (_cfg, key) =>
          Promise.resolve(
            key === "kept.json.gz" ? '{"model":"kept"}' : undefined,
          ),
      });
      const path = `/api/llm/traces/${TRACE_ID}/payload`;
      const wanted = await reqJson(
        app,
        `${path}?archive_key=past%2Fcut.json.gz`,
      );
      expect(wanted.status).toBe(200);
      const parsed = TracePayloadHydrationSchema.parse(wanted.body);
      expect(parsed.search_cut).toBe(cut);
      // Another request of the same trace must not stand in for the wanted one.
      expect(parsed.summary).toBeNull();

      const kept = await reqJson(app, `${path}?archive_key=kept.json.gz`);
      expect(kept.body).toMatchObject({
        archive_object: { model: "kept" },
        summary: null,
        search_cut: false,
      });
      const second = await reqJson(app, `${path}?archive_key=2.json.gz`);
      expect(second.body).toMatchObject({ summary: { span_id: "2" } });
      const traceOnly = await reqJson(app, path);
      expect(traceOnly.body).toMatchObject({
        summary: { span_id: first.span_id },
        search_cut: false,
      });
    },
  );

  it("scans the newest traces when the gateway has no lookup by ID", async () => {
    const { app, forward } = makeFixture({
      handler: (url) =>
        url.pathname.endsWith(TRACE_ID)
          ? new Response(null, { status: 404 })
          : Response.json([makeSampleTraceRow()]),
      tempo: { getTrace: () => Promise.resolve(null) },
    });
    const res = await reqJson(app, `/api/llm/traces/${TRACE_ID}/payload`);
    expect(TracePayloadHydrationSchema.parse(res.body).summary?.trace_id).toBe(
      TRACE_ID,
    );
    expect(forward.mock.calls.at(-1)?.[0].search).toBe("?limit=1000");
  });

  it("returns 502 when S3 archive or Tempo throws a non-not-found error", async () => {
    const sampleRow = makeSampleTraceRow();
    const s3Error = makeFixture({
      handler: () => Response.json([sampleRow]),
      archive: TEST_ARCHIVE,
      archiveReader: () =>
        Promise.reject(new Error("S3 archive read failed (503)")),
      tempo: { getTrace: () => Promise.resolve(null) },
    });
    expect(
      await reqStatus(s3Error.app, `/api/llm/traces/${TRACE_ID}/payload`),
    ).toBe(502);

    const tempoError = makeFixture({
      handler: () => Response.json([sampleRow]),
      archive: TEST_ARCHIVE,
      archiveReader: () => Promise.resolve(undefined),
      tempo: { getTrace: () => Promise.reject(new Error("Tempo HTTP 503")) },
    });
    expect(
      await reqStatus(tempoError.app, `/api/llm/traces/${TRACE_ID}/payload`),
    ).toBe(502);
  });
});

describe("LLM Gateway dev fixture server module", () => {
  it("seeds subscriptions, keys, traces, and hydrated payloads", async () => {
    const app = new Hono();
    mountModules(app, [createFixtureLlmServerModule()]);

    expect(await reqStatus(app, "/readyz/llm")).toBe(200);

    const quotasRes = await reqJson(app, "/api/llm/quotas");
    expect(
      QuotaSnapshotSchema.array()
        .parse(quotasRes.body)
        .map((q) => q.source_cli),
    ).toEqual(["claude", "codex", "agy", "grok", "muse"]);

    const keysRes = await reqJson(app, "/api/llm/keys");
    expect(
      VirtualKeyRecordSchema.array()
        .parse(keysRes.body)
        .map((k) => k.name),
    ).toEqual([
      "hermes",
      "scout-for-lol",
      "temporal",
      "streambot",
      "storm-brain",
      "tasknotes-server",
    ]);

    const tracesRes = await reqJson(
      app,
      "/api/llm/traces?billing_mode=subscription",
    );
    expect(
      TraceArchiveRowSchema.array().parse(tracesRes.body).length,
    ).toBeGreaterThan(0);

    const hydratedRes = await reqJson(
      app,
      `/api/llm/traces/${FIXTURE_LLM_TRACE_IDS.hermesClaude}/payload`,
    );
    const hydrated = TracePayloadHydrationSchema.parse(hydratedRes.body);
    expect(hydrated.source).toBe("both");
    expect(hydrated.archive_object?.["requestHeaders"]).toEqual(
      expect.objectContaining({ authorization: "[REDACTED]" }),
    );
  });

  it("supports live POST/PUT/DELETE/toggle mutations", async () => {
    const app = new Hono();
    mountModules(app, [createFixtureLlmServerModule()]);

    const createdRes = await reqJson(app, "/api/llm/keys", {
      method: "POST",
      body: JSON.stringify({
        name: "eval-runner",
        workload: "evals",
        owner: "jerred",
        allowed_providers: ["openai"],
        allowed_models: ["gpt-5.4-mini"],
        rpm_limit: 20,
        tpm_limit: 50_000,
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = CreateVirtualKeyResponseSchema.parse(createdRes.body);
    expect(created.plaintext_key.startsWith("gw-")).toBe(true);

    const toggleRes = await reqJson(
      app,
      `/api/llm/keys/${created.key.id}/toggle`,
      { method: "POST", body: JSON.stringify({ enabled: false }) },
    );
    expect(toggleRes.status).toBe(200);
    expect(ToggleKeyResponseSchema.parse(toggleRes.body).enabled).toBe(false);

    const aliasRes = await reqJson(app, "/api/llm/aliases", {
      method: "PUT",
      body: JSON.stringify({
        alias: "cheap",
        target_provider: "groq",
        target_model: "llama-3.1-8b-instant",
        enabled: true,
      }),
    });
    expect(aliasRes.status).toBe(200);
    expect(ModelAliasSchema.parse(aliasRes.body).alias).toBe("cheap");

    expect(
      await reqStatus(app, "/api/llm/aliases/cheap", { method: "DELETE" }),
    ).toBe(200);

    expect(
      await reqStatus(app, "/api/llm/kill-switches", {
        method: "POST",
        body: JSON.stringify({
          scope: "provider",
          target: "groq",
          reason: "rate limit test",
          active: true,
        }),
      }),
    ).toBe(200);

    expect(
      await reqStatus(app, "/api/llm/priorities", {
        method: "PUT",
        body: JSON.stringify({ provider: "groq", priority: 1 }),
      }),
    ).toBe(200);
  });
});
