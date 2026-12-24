import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

import { State } from "@shepherdjerred/console-ui";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { fixedClock } from "#shared/time";

import { LlmOverviewPage } from "./overview-page.tsx";
import {
  SetPriorityRequestSchema,
  type KillSwitch,
  type ModelAlias,
  type ProviderPriority,
  type QuotaSnapshot,
  type SpendSummaryRow,
  type TraceArchiveRow,
  type TracePayloadHydration,
  type VirtualKeyRecord,
} from "./schema.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const NOW = "2026-12-16T06:00:00Z";
const TRACE_ID = "aaaa1111bbbb2222cccc3333dddd4444";

function makeFixtureQuotas(): QuotaSnapshot[] {
  return [
    {
      provider: "anthropic",
      account_key: "personal-claude",
      source_cli: "claude",
      host: "macbook",
      plan_tier: "Max 20x",
      credits_balance: null,
      captured_at: NOW,
      windows: [
        {
          window_id: "5h",
          window_label: "5-hour session",
          window_kind: "rolling",
          used_percent: 42.5,
          resets_at: "2026-12-16T08:55:00Z",
        },
        {
          window_id: "7d_all",
          window_label: "7-day all models",
          window_kind: "rolling",
          used_percent: 31,
          resets_at: "2026-12-20T06:00:00Z",
        },
      ],
    },
    {
      provider: "openai",
      account_key: "personal-codex",
      source_cli: "codex",
      host: "karpathy",
      plan_tier: "Pro",
      credits_balance: "$48.50",
      captured_at: NOW,
      windows: [
        {
          window_id: "5h",
          window_label: "5-hour window",
          window_kind: "rolling",
          used_percent: 64,
          resets_at: "2026-12-16T07:50:00Z",
        },
      ],
    },
    {
      provider: "google",
      account_key: "personal-agy",
      source_cli: "agy",
      host: "macbook",
      plan_tier: "Ultra",
      credits_balance: null,
      captured_at: NOW,
      windows: [
        {
          window_id: "gemini_pro",
          window_label: "Gemini 3 Pro",
          window_kind: "rolling",
          used_percent: 22,
          resets_at: "2026-12-16T09:30:00Z",
        },
      ],
    },
    {
      provider: "xai",
      account_key: "personal-grok",
      source_cli: "grok",
      host: "desktop",
      plan_tier: "SuperGrok",
      credits_balance: "$19.00",
      captured_at: NOW,
      windows: [
        {
          window_id: "2h",
          window_label: "2-hour window",
          window_kind: "rolling",
          used_percent: 15,
          resets_at: "2026-12-16T07:35:00Z",
        },
      ],
    },
    {
      provider: "meta",
      account_key: "personal-muse",
      source_cli: "muse",
      host: "desktop",
      plan_tier: "Free",
      credits_balance: null,
      captured_at: NOW,
      windows: [
        {
          window_id: "daily",
          window_label: "Daily quota",
          window_kind: "daily",
          used_percent: 12,
          resets_at: "2026-12-16T20:00:00Z",
        },
      ],
    },
  ];
}

function makeFixturePolicies(): {
  priorities: ProviderPriority[];
  killSwitches: KillSwitch[];
  keys: VirtualKeyRecord[];
  aliases: ModelAlias[];
} {
  return {
    priorities: [
      { provider: "anthropic", priority: 1, updated_at: NOW },
      { provider: "openai", priority: 2, updated_at: NOW },
      { provider: "google", priority: 3, updated_at: NOW },
      { provider: "xai", priority: 4, updated_at: NOW },
      { provider: "meta", priority: 5, updated_at: NOW },
    ],
    killSwitches: [
      {
        id: "33333333-3333-4333-8333-333333333301",
        scope: "global",
        target: "all",
        reason: "Normal gateway operations",
        active: false,
        updated_at: NOW,
      },
    ],
    keys: [
      {
        id: "11111111-1111-4111-8111-111111111101",
        name: "hermes",
        key_prefix: "gw-hermes-01",
        key_hash: "a".repeat(64),
        workload: "agent-runtime",
        owner: "jerred",
        allowed_providers: ["anthropic", "openai"],
        allowed_models: ["claude-sonnet-4-5", "gpt-5.4"],
        rpm_limit: 120,
        tpm_limit: 250_000,
        enabled: true,
        created_at: NOW,
        revoked_at: null,
      },
    ],
    aliases: [
      {
        alias: "smart",
        target_provider: "anthropic",
        target_model: "claude-sonnet-4-5",
        fallback_provider: "openai",
        fallback_model: "gpt-5.4",
        enabled: true,
        updated_at: NOW,
      },
    ],
  };
}

function makeFixtureTelemetry(): {
  spend: SpendSummaryRow[];
  traces: TraceArchiveRow[];
  payload: TracePayloadHydration;
} {
  const spend: SpendSummaryRow[] = [
    {
      caller: "scout-for-lol",
      provider: "openai",
      billing_mode: "api",
      total_cost_usd: 14.82,
      total_input_tokens: 412_000,
      total_output_tokens: 89_500,
      request_count: 134,
    },
    {
      caller: "hermes",
      provider: "anthropic",
      billing_mode: "subscription",
      total_cost_usd: 0,
      total_input_tokens: 184_200,
      total_output_tokens: 41_900,
      request_count: 58,
    },
  ];
  const traces: TraceArchiveRow[] = [
    {
      trace_id: TRACE_ID,
      span_id: "1000000000000001",
      parent_span_id: null,
      billing_mode: "subscription",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      caller: "hermes",
      host: "macbook",
      session_id: "sess-hermes-01",
      subject_kind: "agent_key",
      subject_id: "hermes:macbook",
      archive_bucket: "llm-archive",
      archive_key: `llm-archive/v1/2026/12/16/${TRACE_ID}/1000000000000001.json.gz`,
      sha256: "a".repeat(64),
      compressed_bytes: 940,
      uncompressed_bytes: 3120,
      input_tokens: 4200,
      output_tokens: 680,
      cost_usd: 0.00472,
      status_code: 200,
      started_at: NOW,
    },
    {
      trace_id: "bbbb2222cccc3333dddd4444eeee5555",
      span_id: "2000000000000002",
      parent_span_id: null,
      billing_mode: "api",
      provider: "openai",
      model: "gpt-5.4",
      caller: "scout-for-lol",
      host: "k8s-worker-01",
      session_id: "match-na1-5129041",
      subject_kind: null,
      subject_id: null,
      archive_bucket: "llm-archive",
      archive_key:
        "llm-archive/v1/2026/12/16/bbbb2222cccc3333dddd4444eeee5555/2000000000000002.json.gz",
      sha256: "b".repeat(64),
      compressed_bytes: 720,
      uncompressed_bytes: 2100,
      input_tokens: 3100,
      output_tokens: 510,
      cost_usd: 0.0312,
      status_code: 200,
      started_at: NOW,
    },
  ];
  const payload: TracePayloadHydration = {
    trace_id: TRACE_ID,
    source: "both",
    summary: traces[0] ?? null,
    archive_object: {
      traceId: TRACE_ID,
      spanId: "1000000000000001",
      billingMode: "subscription",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      operation: "chat",
      endpoint: "/v1/messages",
      caller: "hermes",
      workload: "agent-runtime",
      durationMs: 840,
      statusCode: 200,
      requestHeaders: {
        authorization: "[REDACTED]",
        "x-api-key": "[REDACTED]",
      },
      responseHeaders: { "content-type": "application/json" },
      requestBody: {
        model: "claude-sonnet-4-5",
        messages: [{ role: "user", content: "Summarize gateway status" }],
      },
      responseBody: {
        id: "resp_1000",
        choices: [{ message: { role: "assistant", content: "Gateway OK" } }],
      },
    },
    tempo_trace: {
      traceId: TRACE_ID,
      spans: [
        {
          traceId: TRACE_ID,
          spanId: "1000000000000001",
          parentSpanId: null,
          name: "gen_ai.chat",
          startTimeUnixNano: "1797400800000000000",
          endTimeUnixNano: "1797400800840000000",
          status: "ok",
          serviceName: "llm-gateway",
          attributes: {
            "gen_ai.system": "anthropic",
            "gen_ai.request.model": "claude-sonnet-4-5",
            "llm.caller": "hermes",
          },
        },
      ],
    },
  };
  return { spend, traces, payload };
}

function createFixtureDataset() {
  return {
    quotas: makeFixtureQuotas(),
    ...makeFixturePolicies(),
    ...makeFixtureTelemetry(),
  };
}

type FixtureDataset = ReturnType<typeof createFixtureDataset>;

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.pathname + input.search;
  return input.url;
}

function handlePriorityRequest(
  dataset: FixtureDataset,
  priorityUpdates: { provider: string; priority: number }[],
  method: string,
  init?: RequestInit,
): Response {
  if (method !== "POST") {
    return Response.json(
      [...dataset.priorities].toSorted((a, b) => a.priority - b.priority),
    );
  }
  const rawBody = typeof init?.body === "string" ? init.body : "{}";
  const parsed = SetPriorityRequestSchema.parse(JSON.parse(rawBody));
  priorityUpdates.push(parsed);
  const idx = dataset.priorities.findIndex(
    (entry) => entry.provider === parsed.provider,
  );
  if (idx !== -1) {
    dataset.priorities[idx] = {
      provider: parsed.provider,
      priority: parsed.priority,
      updated_at: NOW,
    };
  }
  return Response.json(parsed);
}

function dispatchMockApi(opts: {
  readonly dataset: FixtureDataset;
  readonly priorityUpdates: { provider: string; priority: number }[];
  readonly url: string;
  readonly method: string;
  readonly init?: RequestInit;
}): Response {
  const { dataset, priorityUpdates, url, method, init } = opts;
  if (url.startsWith("/api/llm/quotas")) return Response.json(dataset.quotas);
  if (url.startsWith("/api/llm/priorities")) {
    return handlePriorityRequest(dataset, priorityUpdates, method, init);
  }
  if (url.startsWith("/api/llm/kill-switches")) {
    return Response.json(dataset.killSwitches);
  }
  if (url.startsWith("/api/llm/keys")) return Response.json(dataset.keys);
  if (url.startsWith("/api/llm/aliases")) return Response.json(dataset.aliases);
  if (url.startsWith("/api/llm/spend")) return Response.json(dataset.spend);
  if (url.includes("/payload")) return Response.json(dataset.payload);
  if (url.startsWith("/api/llm/traces")) return Response.json(dataset.traces);
  return Response.json({ error: `Unhandled ${url}` }, { status: 404 });
}

const cleanups: (() => void)[] = [];

async function mountOverview(dataset = createFixtureDataset()) {
  const priorityUpdates: { provider: string; priority: number }[] = [];

  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = resolveRequestUrl(input);
      const method = init?.method ?? "GET";
      return Promise.resolve(
        dispatchMockApi({
          dataset,
          priorityUpdates,
          url,
          method,
          ...(init === undefined ? {} : { init }),
        }),
      );
    });

  let container: HTMLDivElement | undefined;
  let root: Root | undefined;
  let registered = false;
  const cleanup = () => {
    if (root !== undefined) {
      const mountedRoot = root;
      act(() => {
        mountedRoot.unmount();
      });
      root = undefined;
    }
    container?.remove();
    container = undefined;
    fetchMock.mockRestore();
  };

  try {
    const rootRoute = createRootRoute({
      component: () => (
        <div className="ui-panel">
          <Outlet />
        </div>
      ),
    });
    const llmRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/llm",
      component: LlmOverviewPage,
    });
    const stubRoutes = [
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/llm/traces",
        component: () => <div>Traces</div>,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/llm/policies",
        component: () => <div>Policies</div>,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/llm/spend",
        component: () => <div>Spend</div>,
      }),
    ];

    const router = createRouter({
      routeTree: rootRoute.addChildren([llmRoute, ...stubRoutes]),
      history: createMemoryHistory({ initialEntries: ["/llm"] }),
    });
    await router.load();

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <LoadingBlockDefaults
            fallback={<State kind="loading">Loading…</State>}
            renderError={() => <State kind="error">Failed</State>}
          >
            <RouterProvider router={router} />
          </LoadingBlockDefaults>
        </QueryClientProvider>,
      );
    });

    cleanups.push(cleanup);
    registered = true;

    await vi.waitFor(() => {
      expect(container?.textContent).toContain("5-hour session");
      expect(container?.textContent).toContain("scout-for-lol");
      expect(container?.textContent).toContain("hermes");
    });

    return { container, priorityUpdates };
  } finally {
    if (!registered) {
      cleanup();
    }
  }
}

beforeEach(async () => {
  vi.setSystemTime(fixedClock(NOW).now().epochMilliseconds);
  await setViewport(VIEWPORTS.desktop);
});

afterEach(() => {
  for (const fn of cleanups.splice(0)) {
    fn();
  }
  vi.useRealTimers();
});

describe("LLM Console Overview page", () => {
  it.each(THEMES)(
    "renders Concept A Command Center cleanly with zero axe violations in %s theme",
    async (theme) => {
      setTheme(theme);
      const { container } = await mountOverview();

      expect(container.textContent).toContain("Herdr Auto-Pick: Muse");
      expect(container.textContent).toContain("$14.82");
      expect(container.textContent).toContain("claude-sonnet-4-5");
      expect(container.textContent).toContain("$0.0047 API equiv.");
      expect(container.textContent).toContain("$0.03 API cost");
      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);
    },
  );

  it("names the page and each header status once", async () => {
    const { container } = await mountOverview();
    const status = () =>
      container.querySelector(".llm-header-pills .ui-chip")?.textContent;
    await vi.waitFor(() => {
      expect(status()).toBe("Gateway live");
    }, 10_000);
    expect(document.title).toBe("LLM Console · Hub");
  });

  it("names an active global kill-switch once", async () => {
    const dataset = createFixtureDataset();
    const { container } = await mountOverview({
      ...dataset,
      killSwitches: [
        {
          id: "123e4567-e89b-42d3-a456-426614174099",
          scope: "global",
          target: "*",
          active: true,
          reason: "Test halt",
          updated_at: NOW,
        },
      ],
    });
    await vi.waitFor(() => {
      expect(
        container.querySelector(".llm-header-pills .ui-chip")?.textContent,
      ).toBe("Global kill-switch active");
    }, 10_000);
  });

  it("shows unavailable pricing and stale or missing quota readings in context", async () => {
    const dataset = createFixtureDataset();
    dataset.traces = dataset.traces.map((trace) =>
      trace.trace_id === TRACE_ID ? { ...trace, cost_usd: 0 } : trace,
    );
    dataset.quotas = dataset.quotas.map((snapshot) => ({
      ...snapshot,
      windows: snapshot.windows.map((window, index) => {
        if (index !== 0) return window;
        if (snapshot.provider === "anthropic") {
          return { ...window, resets_at: NOW };
        }
        if (snapshot.provider === "openai") {
          return { ...window, used_percent: null };
        }
        return window;
      }),
    }));
    const { container } = await mountOverview(dataset);
    const claude = container.querySelector('[aria-label="Claude quota card"]');
    const codex = container.querySelector('[aria-label="Codex quota card"]');

    expect(container.textContent).toContain("API equivalent unavailable");
    expect(claude?.textContent).toContain("Stale · last read");
    expect(codex?.textContent).toContain("Usage unavailable");
    expect(
      claude?.querySelector('[role="meter"][aria-label="5-hour session"]'),
    ).toBeNull();
    expect(
      codex?.querySelector('[role="meter"][aria-label="5-hour session"]'),
    ).toBeNull();
  });

  it("reorders provider priority and opens the accessible trace payload drawer", async () => {
    setTheme("light");
    const { container, priorityUpdates } = await mountOverview();

    const initialHeadings = [
      ...container.querySelectorAll(".llm-quota-name"),
    ].map((el) => el.textContent?.trim());
    expect(initialHeadings.slice(0, 2)).toEqual(["Claude", "Codex"]);

    const moveCodexUp = container.querySelector(
      'button[aria-label="Move Codex up in Herdr priority"]',
    );
    expect(moveCodexUp).not.toBeNull();
    if (moveCodexUp instanceof HTMLElement) {
      await userEvent.click(moveCodexUp);
    }

    await vi.waitFor(() => {
      expect(priorityUpdates.length).toBeGreaterThanOrEqual(2);
      const reorderedHeadings = [
        ...container.querySelectorAll(".llm-quota-name"),
      ].map((el) => el.textContent?.trim());
      expect(reorderedHeadings.slice(0, 2)).toEqual(["Codex", "Claude"]);
    });
    expect(priorityUpdates).toContainEqual({ provider: "openai", priority: 1 });
    expect(priorityUpdates).toContainEqual({
      provider: "anthropic",
      priority: 2,
    });

    const payloadButton = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Payload",
    );
    expect(payloadButton).not.toBeUndefined();
    if (payloadButton !== undefined) {
      await userEvent.click(payloadButton);
    }

    await vi.waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain("Summarize gateway status");
      expect(dialog?.textContent).toContain("$0.0047 API equiv.");
    });

    await expectNoAxeViolations();
  });
});
