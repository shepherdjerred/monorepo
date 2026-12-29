import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import { createFixtureLlmServerModule } from "#modules/llm/fixtures.ts";
import {
  AuditEntrySchema,
  CatalogModelSchema,
  CatalogReportSchema,
  FacetsSchema,
  FinanceDaySchema,
  FinanceSummarySchema,
  FleetHostSchema,
  GrantSchema,
  GroupedDailySpendRowSchema,
  GroupedSpendRowSchema,
  PlanSchema,
  SessionRowSchema,
  SessionTurnSchema,
  TotalSpendRowSchema,
} from "#modules/llm/reports/schema.ts";
import {
  BudgetPolicySchema,
  SharedBudgetSchema,
  TraceArchiveRowSchema,
  VirtualKeyRecordSchema,
} from "#modules/llm/schema.ts";
import { createLlmGatewayServerModule } from "#modules/llm/server.ts";
import { UNCONFIRMED_WRITE } from "#modules/llm/reports/api-error.ts";
import { mountModules } from "#server/platform/module";
import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";
import { systemClock } from "#shared/time";

const KEY_ID = "11111111-1111-4111-8111-111111111101";

function proxyTo(answer: () => Response) {
  const forward = vi.fn<NonNullable<HubProxyUpstreamConfig["fetch"]>>(() =>
    Promise.resolve(answer()),
  );
  const app = new Hono();
  mountModules(app, [
    createLlmGatewayServerModule({
      origin: "http://gateway.test",
      token: "fixture-token",
      authorize: () => Promise.resolve(null),
      fetch: forward,
    }),
  ]);
  return { app, forward };
}

function fixtureApp(): Hono {
  const app = new Hono();
  mountModules(app, [createFixtureLlmServerModule()]);
  return app;
}

async function read<T extends z.ZodType>(
  app: Hono,
  path: string,
  schema: T,
): Promise<z.infer<T>> {
  const response = await app.request(`/api/llm${path}`);
  expect(response.status).toBe(200);
  return schema.parse(await response.json());
}

function requests(rows: readonly { request_count: number }[]): number {
  return rows.reduce((total, row) => total + row.request_count, 0);
}

describe("LLM Gateway reporting proxy", () => {
  it.each([404, 405])(
    "reports a route the gateway lacks (bare %i) as not available",
    async (status) => {
      const { app } = proxyTo(() => new Response(null, { status }));
      const response = await app.request("/api/llm/finance/summary");
      expect(response.status).toBe(501);
      expect(await response.json()).toEqual({
        error: "The running LLM Gateway does not offer this yet",
      });
    },
  );

  it("keeps the gateway's own 404 and its message", async () => {
    const body = { error: { code: "not_found", message: "no turns" } };
    const { app } = proxyTo(() => Response.json(body, { status: 404 }));
    const response = await app.request("/api/llm/sessions/s-1/turns");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(body);
  });

  it("escapes session keys and passes the paging cursor back", async () => {
    const { app, forward } = proxyTo(() =>
      Response.json([], { headers: { "x-next-cursor": "abc" } }),
    );
    const turns = await app.request(
      `/api/llm/sessions/${encodeURIComponent("a/b?c")}/turns?limit=5`,
    );
    expect(turns.headers.get("x-next-cursor")).toBe("abc");
    expect(forward.mock.calls.at(-1)?.[0].toString()).toBe(
      "http://gateway.test/admin/v1/sessions/a%2Fb%3Fc/turns?limit=5",
    );
  });

  it("forwards a repeated filter as several values, commas and all", async () => {
    const { app, forward } = proxyTo(() => Response.json([]));
    const query =
      "provider=xai&host=a&host=b%2Cc&status_class=4xx&status_class=5xx";
    for (const path of ["/traces", "/facets", "/sessions", "/spend"]) {
      const response = await app.request(`/api/llm${path}?${query}`);
      expect(response.status).toBe(200);
      const target = new URL(String(forward.mock.calls.at(-1)?.[0]));
      expect(target.searchParams.getAll("host")).toEqual(["a", "b,c"]);
      expect(target.searchParams.getAll("provider")).toEqual(["xai"]);
      expect(target.searchParams.getAll("status_class")).toEqual([
        "4xx",
        "5xx",
      ]);
    }
    forward.mockClear();
    for (const bad of [
      "/traces?status_class=404",
      "/sessions?host=a&host=",
      "/spend?group_by=total&group_by=host",
      "/finance/daily?since=yesterday",
    ]) {
      const response = await app.request(`/api/llm${bad}`);
      expect(response.status).toBe(400);
    }
    expect(forward).not.toHaveBeenCalled();
  });

  it("passes on that the gateway is busy, and for how long", async () => {
    const { app } = proxyTo(() =>
      Response.json(
        { error: { code: "busy", message: "too many reports" } },
        { status: 429, headers: { "retry-after": "3" } },
      ),
    );
    const response = await app.request("/api/llm/sessions");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
  });

  it("says that the gateway is busy when a single trace is opened", async () => {
    const { app } = proxyTo(() =>
      Response.json(
        { error: { code: "busy", message: "other reports are running" } },
        { status: 503, headers: { "retry-after": "5" } },
      ),
    );
    const response = await app.request(
      `/api/llm/traces/${"a".repeat(32)}/payload`,
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
  });

  it("names the verified operator on writes and never on reads", async () => {
    const { app, forward } = proxyTo(() => Response.json({}));
    const headers = {
      "tailscale-user-login": "operator@example.com",
      "x-llm-admin-actor": "forged",
    };
    await app.request("/api/llm/catalog", { headers });
    expect(forward.mock.calls.at(-1)?.[1].headers).not.toHaveProperty(
      "x-llm-admin-actor",
    );
    await app.request(`/api/llm/keys/${KEY_ID}`, { method: "DELETE", headers });
    expect(forward.mock.calls.at(-1)?.[1]).toMatchObject({
      method: "DELETE",
      headers: { "x-llm-admin-actor": "operator@example.com" },
    });
  });

  it("says that a write without an answer may have been made", async () => {
    const answers = [
      () => {
        throw new Error("socket closed");
      },
      () => new Response("<html>bad gateway</html>", { status: 502 }),
      () => Response.json({ error: "commit failed" }, { status: 500 }),
      () => Response.json({ error: "timed out" }, { status: 504 }),
      () => new Response("made", { status: 201 }),
    ];
    for (const answer of answers) {
      const { app, forward } = proxyTo(answer);
      const response = await app.request("/api/llm/finance/grants", {
        method: "POST",
        body: JSON.stringify({
          provider: "openai",
          grant_type: "prepaid",
          amount_usd: 5,
        }),
      });
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({ error: UNCONFIRMED_WRITE });
      expect(forward).toHaveBeenCalledTimes(1);
    }
  });

  it("does not doubt a write that the gateway refused", async () => {
    const { app } = proxyTo(() => new Response("no", { status: 422 }));
    const response = await app.request(`/api/llm/keys/${KEY_ID}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(502);
  });

  it("rejects bad input before it reaches the gateway", async () => {
    const { app, forward } = proxyTo(() => Response.json({}));
    const send = async (path: string, method: string, body?: unknown) => {
      const response = await app.request(`/api/llm${path}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return response.status;
    };
    expect(await send("/spend?group_by=owner", "GET")).toBe(400);
    expect(await send("/keys/not-a-uuid", "DELETE")).toBe(400);
    expect(await send(`/keys/${KEY_ID}`, "PATCH", { name: "new" })).toBe(400);
    expect(
      await send(`/keys/${KEY_ID}`, "PATCH", { tpm_limit: 2_147_483_648 }),
    ).toBe(400);
    expect(
      await send(`/keys/${KEY_ID}/rotate`, "POST", { grace_seconds: 604_801 }),
    ).toBe(400);
    expect(
      await send("/finance/grants", "POST", {
        provider: "openai",
        grant_type: "monthly_subscription",
        amount_usd: 5,
      }),
    ).toBe(400);
    expect(
      await send("/finance/plans/openai", "PATCH", { billing_cycle_day: 29 }),
    ).toBe(400);
    expect(forward).not.toHaveBeenCalled();
  });

  it("keeps null in a key update, because it clears the stored value", async () => {
    const { app, forward } = proxyTo(() => Response.json({}));
    await app.request(`/api/llm/keys/${KEY_ID}`, {
      method: "PATCH",
      body: JSON.stringify({ rpm_limit: null, owner: "jerred" }),
    });
    expect(forward.mock.calls.at(-1)?.[1].body).toBe(
      JSON.stringify({ owner: "jerred", rpm_limit: null }),
    );
  });
});

describe("a read that the gateway stops", () => {
  it("passes a stopped report on without asking for a retry", async () => {
    const { app } = proxyTo(() =>
      Response.json(
        { error: { code: "timed_out", message: "statement timeout" } },
        { status: 504 },
      ),
    );
    for (const path of ["/spend", "/traces"]) {
      const response = await app.request(`/api/llm${path}`);
      expect(response.status).toBe(504);
      expect(response.headers.get("retry-after")).toBeNull();
      expect(await response.text()).toContain("Choose a shorter time range");
    }
  });

  it.each([`/traces/${"a".repeat(32)}/payload`, "/sessions/s1/turns"])(
    "does not blame a time range when the lookup %s is stopped",
    async (path) => {
      const { app } = proxyTo(() =>
        Response.json({ error: { code: "timed_out" } }, { status: 504 }),
      );
      const response = await app.request(`/api/llm${path}`);
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({
        error: "The LLM Gateway took too long to find this. Try again later.",
      });
    },
  );

  it("asks for a shorter range when a report takes too long", async () => {
    const { app } = proxyTo(() => {
      throw new Error("aborted");
    });
    const clock = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(AbortSignal.abort());
    const response = await app.request("/api/llm/sessions");
    clock.mockRestore();
    expect(response.status).toBe(504);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).toEqual({
      error: "The LLM Gateway took too long. Choose a shorter time range.",
    });
  });
});

describe("LLM Gateway fixture reports", () => {
  it("answers every report in the gateway's shape", async () => {
    const app = fixtureApp();
    await read(app, "/keys", VirtualKeyRecordSchema.array().min(1));
    await read(app, "/budgets", BudgetPolicySchema.array().min(1));
    await read(app, "/shared-budgets", SharedBudgetSchema.array().min(1));
    await read(app, "/finance/plans", PlanSchema.array().min(1));
    await read(app, "/finance/grants", GrantSchema.array().min(1));
    await read(app, "/audit-log", AuditEntrySchema.array().min(1));
    await read(app, "/facets", FacetsSchema);
    const catalog = await read(app, "/catalog", CatalogReportSchema);
    expect(catalog.observed_30d.some((row) => row.catalog_id === null)).toBe(
      true,
    );
    // Nothing may show a field that the entry lacks as "null".
    expect(JSON.stringify(catalog.models)).not.toContain("null");
    const fleet = await read(app, "/fleet/parity", FleetHostSchema.array());
    expect(fleet.some((host) => host.heartbeat === null)).toBe(true);
    const finance = await read(app, "/finance/summary", FinanceSummarySchema);
    expect(
      finance.providers.some((row) => row.provider_billed_usd === null),
    ).toBe(true);
  });

  it("agrees across sessions, spend, and daily spend", async () => {
    const app = fixtureApp();
    const until = systemClock.now().toString();
    const since = systemClock.now().subtract({ hours: 168 }).toString();
    const window = `since=${since}&until=${until}`;
    const sessions = await read(
      app,
      `/sessions?${window}&limit=500`,
      SessionRowSchema.array().min(1),
    );
    const spend = await read(
      app,
      `/spend?${window}&group_by=provider`,
      GroupedSpendRowSchema.array().min(1),
    );
    const daily = await read(
      app,
      `/spend/daily?${window}&group_by=model`,
      GroupedDailySpendRowSchema.array().min(1),
    );
    expect(requests(spend)).toBe(requests(daily));
    expect(requests(sessions)).toBe(requests(daily));

    const key = encodeURIComponent(sessions[0]?.session_key ?? "");
    const turns = await read(
      app,
      `/sessions/${key}/turns`,
      SessionTurnSchema.array().min(1),
    );
    expect(turns).toHaveLength(sessions[0]?.request_count ?? 0);
  });

  it("totals a slice in one row and splits the cash by day", async () => {
    const app = fixtureApp();
    const slice = "provider=openai&provider=xai";
    const [total] = await read(
      app,
      `/spend?${slice}&group_by=total`,
      TotalSpendRowSchema.array().length(1),
    );
    const groups = await read(
      app,
      `/spend?${slice}&group_by=provider`,
      GroupedSpendRowSchema.array().min(2),
    );
    expect(total?.request_count).toBe(requests(groups));

    const summary = await read(app, "/finance/summary", FinanceSummarySchema);
    const days = await read(
      app,
      "/finance/daily",
      FinanceDaySchema.array().min(1),
    );
    expect(
      days.reduce((sum, row) => sum + row.net_cash_api_usd, 0),
    ).toBeCloseTo(summary.total.net_cash_api_usd, 6);
  });

  it("pages traces through the cursor without repeats", async () => {
    const app = fixtureApp();
    const first = await app.request("/api/llm/traces?limit=20");
    const cursor = first.headers.get("x-next-cursor");
    expect(cursor).not.toBeNull();
    const firstPage = TraceArchiveRowSchema.array().parse(await first.json());
    const secondPage = await read(
      app,
      `/traces?limit=20&cursor=${cursor ?? ""}`,
      TraceArchiveRowSchema.array(),
    );
    const ids = [...firstPage, ...secondPage].map((row) => row.span_id);
    expect(new Set(ids).size).toBe(40);
  });
});

it("reads a catalog entry whose missing fields are null at any depth", () => {
  const entry = {
    id: "demo-model",
    provider: "openai",
    displayName: "Demo",
    status: "current",
  };
  expect(
    CatalogModelSchema.parse({
      ...entry,
      pricingOnly: null,
      apiEquivalentModel: null,
      pricingAliases: null,
      pricing: {
        modality: "text",
        input: 0,
        cacheWrite: null,
        cacheWriteByTtl: { "5m": 1, "1h": null },
      },
      pricingPeriods: [
        {
          effectiveFrom: null,
          effectiveUntil: "2027-01-01T00:00:00Z",
          pricing: { modality: "text", input: 1, output: null },
        },
      ],
    }),
  ).toEqual({
    ...entry,
    pricing: { modality: "text", input: 0, cacheWriteByTtl: { "5m": 1 } },
    pricingPeriods: [
      {
        effectiveUntil: "2027-01-01T00:00:00Z",
        pricing: { modality: "text", input: 1 },
      },
    ],
  });
});
