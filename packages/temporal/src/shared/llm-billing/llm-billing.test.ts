import { describe, expect, test } from "vitest";
import {
  fetchOpenAiBilling,
  fetchOpenAiProjectCaps,
  openAiBillingUrl,
} from "./openai.ts";
import { fetchAnthropicBilling } from "./anthropic.ts";
import type { BillingFetch } from "@shepherdjerred/ops-clients/llm-billing/http.ts";
import { DEFAULT_ACCOUNT } from "./shared.ts";

// 2026-09-24T15:00:00Z; the UTC day starts at 2026-09-24T00:00:00Z.
const NOW = new Date("2026-09-24T15:00:00Z");
const TODAY = Math.floor(Date.UTC(2026, 8, 24) / 1000);
const YESTERDAY = TODAY - 86_400;
const MONTH_START = Math.floor(Date.UTC(2026, 8, 1) / 1000);

test("billing query metadata preserves reviewed query bytes without dispatch", () => {
  expect(
    openAiBillingUrl("usage/completions", {
      start_time: "100",
      end_time: "160",
      bucket_width: "1m",
      limit: "1",
      "models[]": ["reviewed-model"],
      "group_by[]": ["api_key_id", "project_id", "model", "service_tier"],
    }).toString(),
  ).toBe(
    "https://api.openai.com/v1/organization/usage/completions?start_time=100&end_time=160&bucket_width=1m&limit=1&models%5B%5D=reviewed-model&group_by%5B%5D=api_key_id&group_by%5B%5D=project_id&group_by%5B%5D=model&group_by%5B%5D=service_tier",
  );
  expect(
    openAiBillingUrl(
      "usage/decisions",
      {
        start_time: "100",
        end_time: "160",
        bucket_width: "1d",
        limit: "1",
        group_by: ["project_id", "model", "service_tier"],
      },
      "cursor_2",
    ).toString(),
  ).toBe(
    "https://api.openai.com/v1/organization/usage/decisions?start_time=100&end_time=160&bucket_width=1d&limit=1&group_by=project_id&group_by=model&group_by=service_tier&page=cursor_2",
  );
});

function router(routes: Record<string, (url: URL) => unknown>): {
  fetcher: BillingFetch;
  seen: URL[];
} {
  const seen: URL[] = [];
  const fetcher: BillingFetch = (input) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    seen.push(url);
    const handler = routes[url.pathname];
    return Promise.resolve(
      handler === undefined
        ? new Response("not found", { status: 404 })
        : Response.json(handler(url)),
    );
  };
  return { fetcher, seen };
}

const emptyPage = () => ({
  data: [],
  has_more: false,
  next_page: null,
});

function fetchCostsOnly(costs: (url: URL) => unknown) {
  const { fetcher } = router({
    "/v1/organization/projects": () => ({ data: [], has_more: false }),
    "/v1/organization/costs": costs,
    "/v1/organization/usage/completions": emptyPage,
    "/v1/organization/usage/decisions": emptyPage,
  });
  return fetchOpenAiBilling({
    adminKey: "k",
    now: NOW,
    fetcher,
  });
}

test("reads capped active projects, skips uncapped and archived projects, and preserves duplicate names by id", async () => {
  const { fetcher, seen } = router({
    "/v1/organization/projects": (url) => ({
      data: [
        {
          id: "proj_a",
          name: "Temporal / renovate-enrichment",
          status: "active",
        },
        { id: "proj_b", name: "Temporal / new-workload", status: "active" },
        { id: "proj_c1", name: "Scout", status: "active" },
        { id: "proj_c2", name: "Scout", status: "active" },
        ...(url.searchParams.get("include_archived") === "true"
          ? [
              {
                id: "proj_archived",
                name: "Archived Scout",
                status: "archived",
              },
            ]
          : []),
      ],
      has_more: false,
    }),
    "/v1/organization/projects/proj_a/spend_limit": () => ({
      threshold_amount: 3000,
      currency: "USD",
      interval: "month",
    }),
    "/v1/organization/projects/proj_c1/spend_limit": () => ({
      threshold_amount: 2500,
      currency: "USD",
      interval: "month",
    }),
    "/v1/organization/projects/proj_c2/spend_limit": () => ({
      threshold_amount: 1200,
      currency: "USD",
      interval: "month",
    }),
    "/v1/organization/projects/proj_archived/spend_limit": () => ({
      threshold_amount: 5000,
      currency: "USD",
      interval: "month",
    }),
  });
  const result = await fetchOpenAiProjectCaps({
    adminKey: "k",
    fetcher,
    cancellationSignal: undefined,
  });
  expect(result).toEqual([
    {
      projectId: "proj_a",
      account: "Temporal / renovate-enrichment",
      capUsd: 30,
    },
    { projectId: "proj_c1", account: "Scout", capUsd: 25 },
    { projectId: "proj_c2", account: "Scout", capUsd: 12 },
  ]);
  const projectsUrl = seen.find(
    (url) => url.pathname === "/v1/organization/projects",
  );
  expect(projectsUrl?.searchParams.get("include_archived")).toBeNull();
  expect(seen.map((url) => url.pathname)).toEqual([
    "/v1/organization/projects",
    "/v1/organization/projects/proj_a/spend_limit",
    "/v1/organization/projects/proj_b/spend_limit",
    "/v1/organization/projects/proj_c1/spend_limit",
    "/v1/organization/projects/proj_c2/spend_limit",
  ]);
});

describe("OpenAI billed cost", () => {
  test("splits today from the trailing week and names each project", async () => {
    const { fetcher, seen } = router({
      "/v1/organization/projects": () => ({
        data: [
          { id: "proj_birmel", name: "Birmel" },
          { id: "proj_scout", name: "Scout for LoL" },
        ],
        has_more: false,
      }),
      "/v1/organization/costs": () => ({
        data: [
          {
            start_time: YESTERDAY,
            results: [
              {
                amount: { value: 1.5, currency: "usd" },
                project_id: "proj_birmel",
              },
            ],
          },
          {
            start_time: TODAY,
            results: [
              {
                amount: { value: 0.25, currency: "usd" },
                project_id: "proj_birmel",
              },
              {
                amount: { value: 3, currency: "usd" },
                project_id: "proj_scout",
              },
            ],
          },
        ],
        has_more: false,
        next_page: null,
      }),
      "/v1/organization/usage/completions": () => ({
        data: [
          {
            start_time: TODAY,
            results: [
              {
                project_id: "proj_birmel",
                model: "gpt-5.6-sol",
                service_tier: "default",
                input_tokens: 100,
                output_tokens: 20,
              },
            ],
          },
        ],
        has_more: false,
        next_page: null,
      }),
      "/v1/organization/usage/decisions": emptyPage,
    });

    const result = await fetchOpenAiBilling({
      adminKey: "k",
      now: NOW,
      fetcher,
    });

    expect(result.costs).toEqual(
      expect.arrayContaining([
        {
          provider: "openai",
          accountId: "proj_birmel",
          account: "Birmel",
          archived: false,
          todayUsd: 0.25,
          trailingSevenDaysUsd: 1.75,
          monthToDateUsd: 1.75,
        },
        {
          provider: "openai",
          accountId: "proj_scout",
          account: "Scout for LoL",
          archived: false,
          todayUsd: 3,
          trailingSevenDaysUsd: 3,
          monthToDateUsd: 3,
        },
      ]),
    );
    expect(result.tokens).toContainEqual({
      provider: "openai",
      account: "Birmel",
      model: "gpt-5.6-sol",
      serviceTier: "default",
      type: "input",
      tokens: 100,
    });
    // Costs window starts at the earlier of UTC month start and 6 days ago.
    const costsUrl = seen.find((url) => url.pathname.endsWith("/costs"));
    expect(costsUrl?.searchParams.get("start_time")).toBe(String(MONTH_START));
    expect(costsUrl?.searchParams.getAll("group_by")).toEqual([
      "project_id",
      "line_item",
    ]);
  });

  test("follows cost pagination to the end", async () => {
    let calls = 0;
    const result = await fetchCostsOnly((url) => {
      calls += 1;
      return url.searchParams.get("page") === null
        ? {
            data: [
              {
                start_time: TODAY,
                results: [
                  { amount: { value: 1, currency: "usd" }, project_id: null },
                ],
              },
            ],
            has_more: true,
            next_page: "page_2",
          }
        : {
            data: [
              {
                start_time: TODAY,
                results: [
                  { amount: { value: 2, currency: "usd" }, project_id: null },
                ],
              },
            ],
            has_more: false,
            next_page: null,
          };
    });
    expect(calls).toBe(2);
    expect(result.costs).toEqual([
      {
        provider: "openai",
        accountId: DEFAULT_ACCOUNT,
        account: DEFAULT_ACCOUNT,
        archived: false,
        todayUsd: 3,
        trailingSevenDaysUsd: 3,
        monthToDateUsd: 3,
      },
    ]);
  });

  test("labels a project the listing did not return by its id, not someone else's name", async () => {
    const result = await fetchCostsOnly(() => ({
      data: [
        {
          start_time: TODAY,
          results: [
            { amount: { value: 1, currency: "usd" }, project_id: "proj_new" },
          ],
        },
      ],
      has_more: false,
      next_page: null,
    }));
    expect(result.costs[0]?.account).toBe("proj_new");
  });

  test("a failed cost request fails the reconciliation", async () => {
    const { fetcher } = router({});
    await expect(
      fetchOpenAiBilling({ adminKey: "k", now: NOW, fetcher }),
    ).rejects.toThrow("OpenAI billing request failed: 404");
  });
});

describe("OpenAI duplicate project names and archived status", () => {
  test("preserves distinct project ids and archived status across duplicate display names", async () => {
    const { fetcher } = router({
      "/v1/organization/projects": () => ({
        data: [
          { id: "proj_active", name: "Scout for LoL", status: "active" },
          {
            id: "proj_archived",
            name: "Scout for LoL",
            status: "archived",
            archived_at: 1_789_000_000,
          },
        ],
        has_more: false,
      }),
      "/v1/organization/costs": () => ({
        data: [
          {
            start_time: TODAY,
            results: [
              {
                amount: { value: 2.5, currency: "usd" },
                project_id: "proj_active",
              },
              {
                amount: { value: 9, currency: "usd" },
                project_id: "proj_archived",
              },
            ],
          },
        ],
        has_more: false,
        next_page: null,
      }),
      "/v1/organization/usage/completions": emptyPage,
      "/v1/organization/usage/decisions": emptyPage,
    });

    const result = await fetchOpenAiBilling({
      adminKey: "k",
      now: NOW,
      fetcher,
    });

    expect(result.costs).toEqual(
      expect.arrayContaining([
        {
          provider: "openai",
          accountId: "proj_active",
          account: "Scout for LoL",
          archived: false,
          todayUsd: 2.5,
          trailingSevenDaysUsd: 2.5,
          monthToDateUsd: 2.5,
        },
        {
          provider: "openai",
          accountId: "proj_archived",
          account: "Scout for LoL",
          archived: true,
          todayUsd: 9,
          trailingSevenDaysUsd: 9,
          monthToDateUsd: 9,
        },
      ]),
    );
  });
});

describe("OpenAI decisions usage reconciliation", () => {
  test("paginates usage/decisions and aggregates token series shared with usage/completions", async () => {
    let decisionCalls = 0;
    const { fetcher, seen } = router({
      "/v1/organization/projects": () => ({
        data: [
          { id: "proj_birmel", name: "Birmel" },
          { id: "proj_scout", name: "Scout for LoL" },
        ],
        has_more: false,
      }),
      "/v1/organization/costs": () => ({
        data: [],
        has_more: false,
        next_page: null,
      }),
      "/v1/organization/usage/completions": () => ({
        data: [
          {
            start_time: TODAY,
            results: [
              {
                project_id: "proj_birmel",
                model: "gpt-6-luna",
                service_tier: "default",
                input_tokens: 400,
                output_tokens: 60,
              },
            ],
          },
        ],
        has_more: false,
        next_page: null,
      }),
      "/v1/organization/usage/decisions": (url) => {
        decisionCalls += 1;
        return url.searchParams.get("page") === null
          ? {
              data: [
                {
                  start_time: TODAY,
                  results: [
                    {
                      project_id: "proj_birmel",
                      model: "gpt-6-luna",
                      service_tier: "default",
                      input_tokens: 900,
                      output_tokens: 30,
                    },
                  ],
                },
              ],
              has_more: true,
              next_page: "decisions_page_2",
            }
          : {
              data: [
                {
                  start_time: TODAY,
                  results: [
                    {
                      project_id: "proj_birmel",
                      model: "gpt-6-luna",
                      service_tier: null,
                      input_tokens: 100,
                    },
                    {
                      project_id: "proj_scout",
                      model: "gpt-6-luna",
                      service_tier: "default",
                      input_tokens: 250,
                      output_tokens: 0,
                    },
                  ],
                },
              ],
              has_more: false,
              next_page: null,
            };
      },
    });

    const result = await fetchOpenAiBilling({
      adminKey: "k",
      now: NOW,
      fetcher,
    });

    expect(decisionCalls).toBe(2);
    const decisionsUrl = seen.find((url) =>
      url.pathname.endsWith("/usage/decisions"),
    );
    expect(decisionsUrl?.searchParams.get("start_time")).toBe(
      String(MONTH_START),
    );
    expect(decisionsUrl?.searchParams.get("bucket_width")).toBe("1d");
    expect(decisionsUrl?.searchParams.getAll("group_by")).toEqual([
      "project_id",
      "model",
      "service_tier",
    ]);

    expect(result.tokens).toHaveLength(4);
    expect(result.tokens).toEqual(
      expect.arrayContaining([
        {
          provider: "openai",
          account: "Birmel",
          model: "gpt-6-luna",
          serviceTier: "default",
          type: "input",
          tokens: 1400,
        },
        {
          provider: "openai",
          account: "Birmel",
          model: "gpt-6-luna",
          serviceTier: "default",
          type: "output",
          tokens: 90,
        },
        {
          provider: "openai",
          account: "Scout for LoL",
          model: "gpt-6-luna",
          serviceTier: "default",
          type: "input",
          tokens: 250,
        },
        {
          provider: "openai",
          account: "Scout for LoL",
          model: "gpt-6-luna",
          serviceTier: "default",
          type: "output",
          tokens: 0,
        },
      ]),
    );
  });

  test("a failed usage/decisions request fails the reconciliation", async () => {
    const { fetcher } = router({
      "/v1/organization/projects": () => ({ data: [], has_more: false }),
      "/v1/organization/costs": () => ({
        data: [],
        has_more: false,
        next_page: null,
      }),
      "/v1/organization/usage/completions": () => ({
        data: [],
        has_more: false,
        next_page: null,
      }),
    });
    await expect(
      fetchOpenAiBilling({ adminKey: "k", now: NOW, fetcher }),
    ).rejects.toThrow("OpenAI billing request failed: 404");
  });
});

const splitUsage = (model: string, split: Record<string, number | null>) => ({
  project_id: null,
  model,
  service_tier: "incentivized",
  input_tokens: 100,
  output_tokens: 10,
  ...split,
});
const usagePage = (results: readonly unknown[]) => () => ({
  data: [{ start_time: TODAY, results }],
  has_more: false,
  next_page: null,
});

test("OpenAI's cached split is reported per source, and a missing number stays missing", async () => {
  const full = {
    input_cached_tokens: 60,
    input_cache_write_tokens: 20,
    input_cache_write_12h_tokens: 0,
  };
  const { fetcher } = router({
    "/v1/organization/projects": () => ({ data: [], has_more: false }),
    "/v1/organization/costs": usagePage([]),
    "/v1/organization/usage/completions": usagePage([
      splitUsage("gpt-6-luna", full),
      splitUsage("gpt-6-luna", { ...full, input_cache_write_tokens: null }),
      splitUsage("gpt-6-luna", full),
      splitUsage("gpt-6-sol", {}),
    ]),
    "/v1/organization/usage/decisions": usagePage([
      splitUsage("gpt-6-luna", { input_cached_tokens: 5 }),
    ]),
  });

  const result = await fetchOpenAiBilling({
    adminKey: "k",
    now: NOW,
    fetcher,
  });

  const row = {
    provider: "openai",
    account: "default",
    model: "gpt-6-luna",
    serviceTier: "incentivized",
  };
  expect(result.inputSplit).toEqual([
    { ...row, source: "completions", type: "cached", tokens: 180 },
    { ...row, source: "completions", type: "cache_write_12h", tokens: 0 },
    { ...row, source: "decisions", type: "cached", tokens: 5 },
  ]);
  // The existing input and output rows do not change.
  expect(new Set(result.tokens.map((entry) => entry.type))).toEqual(
    new Set(["input", "output"]),
  );
});

describe("Anthropic billed cost", () => {
  test("converts cents, splits today/7d/mtd, and reconciles per-key usage with context windows", async () => {
    const earlierInMonth = MONTH_START + 86_400;
    const { fetcher, seen } = router({
      "/v1/organizations/workspaces": () => ({
        data: [{ id: "wrkspc_prod", name: "prod" }],
        has_more: false,
      }),
      "/v1/organizations/api_keys": () => ({
        data: [{ id: "apikey_hermes", name: "hermes" }],
        has_more: false,
      }),
      "/v1/organizations/analytics/cost": () => ({
        data: [
          {
            starting_at: new Date(earlierInMonth * 1000).toISOString(),
            group: { workspace_id: "wrkspc_prod" },
            cost: { amount: "500", currency: "USD" },
          },
          {
            starting_at: new Date(YESTERDAY * 1000).toISOString(),
            group: { workspace_id: "wrkspc_prod" },
            cost: { amount: "250", currency: "USD" },
          },
          {
            starting_at: new Date(TODAY * 1000).toISOString(),
            group: { workspace_id: "wrkspc_prod" },
            cost: { amount: "125.5", currency: "USD" },
          },
          {
            starting_at: new Date(TODAY * 1000).toISOString(),
            group: { workspace_id: null },
            cost: { amount: "10", currency: "USD" },
          },
        ],
        has_more: false,
        next_page: null,
      }),
      "/v1/organizations/usage_report/messages": () => ({
        data: [
          {
            starting_at: new Date(YESTERDAY * 1000).toISOString(),
            results: [
              {
                api_key_id: "apikey_hermes",
                workspace_id: null,
                model: "claude-opus-5-5",
                service_tier: "standard",
                context_window: "200k-1M",
                uncached_input_tokens: 0,
                cache_read_input_tokens: 10_000_000,
                cache_creation: {
                  ephemeral_5m_input_tokens: 0,
                  ephemeral_1h_input_tokens: 0,
                },
                output_tokens: 0,
              },
            ],
          },
          {
            starting_at: new Date(TODAY * 1000).toISOString(),
            results: [
              {
                api_key_id: "apikey_hermes",
                workspace_id: null,
                model: "claude-opus-5-5",
                service_tier: "standard",
                context_window: "200k-1M",
                uncached_input_tokens: 0,
                cache_read_input_tokens: 5_000_000,
                cache_creation: {
                  ephemeral_5m_input_tokens: 0,
                  ephemeral_1h_input_tokens: 250_000,
                },
                output_tokens: 50_000,
              },
            ],
          },
        ],
        has_more: false,
        next_page: null,
      }),
    });

    const result = await fetchAnthropicBilling({
      adminKey: "k",
      now: NOW,
      fetcher: (url, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get("anthropic-beta")).toBe(
          url instanceof URL && url.pathname.endsWith("/analytics/cost")
            ? "analytics-usage-cost-2026-08-24"
            : null,
        );
        return fetcher(url, init);
      },
    });

    const prodCost = result.costs.find((c) => c.account === "prod");
    expect(prodCost).toBeDefined();
    expect(prodCost?.todayUsd).toBeCloseTo(1.255, 6);
    expect(prodCost?.trailingSevenDaysUsd).toBeCloseTo(3.755, 6);
    expect(prodCost?.monthToDateUsd).toBeCloseTo(8.755, 6);
    expect(result.costs).toContainEqual({
      provider: "anthropic",
      accountId: DEFAULT_ACCOUNT,
      account: DEFAULT_ACCOUNT,
      archived: false,
      todayUsd: 0.1,
      trailingSevenDaysUsd: 0.1,
      monthToDateUsd: 0.1,
    });
    // Opus 5.5: cacheRead $0.20/M, cacheWrite1h $8/M, output $20/M
    // Yesterday: 10M * 0.20 = $2.00
    // Today: 5M * 0.20 ($1.00) + 0.25M * 8 ($2.00) + 0.05M * 20 ($1.00) = $4.00
    expect(result.keyCosts).toHaveLength(1);
    expect(result.keyCosts[0]).toMatchObject({
      provider: "anthropic",
      account: DEFAULT_ACCOUNT,
      apiKey: "hermes",
      model: "claude-opus-5-5",
      serviceTier: "standard",
      contextWindow: "200k-1M",
    });
    expect(result.keyCosts[0]?.todayUsd).toBeCloseTo(4, 6);
    expect(result.keyCosts[0]?.trailingSevenDaysUsd).toBeCloseTo(6, 6);
    expect(result.keyTokens).toEqual(
      expect.arrayContaining([
        {
          provider: "anthropic",
          account: DEFAULT_ACCOUNT,
          apiKey: "hermes",
          model: "claude-opus-5-5",
          serviceTier: "standard",
          contextWindow: "200k-1M",
          type: "cache_read",
          tokens: 5_000_000,
        },
        {
          provider: "anthropic",
          account: DEFAULT_ACCOUNT,
          apiKey: "hermes",
          model: "claude-opus-5-5",
          serviceTier: "standard",
          contextWindow: "200k-1M",
          type: "cache_write_1h",
          tokens: 250_000,
        },
        {
          provider: "anthropic",
          account: DEFAULT_ACCOUNT,
          apiKey: "hermes",
          model: "claude-opus-5-5",
          serviceTier: "standard",
          contextWindow: "200k-1M",
          type: "output",
          tokens: 50_000,
        },
      ]),
    );
    const report = seen.find((url) => url.pathname.endsWith("/analytics/cost"));
    expect(report?.searchParams.get("time_bucket_width")).toBe("1d");
    expect(report?.searchParams.getAll("group_by[]")).toEqual(["workspace_id"]);
    // Daily buckets only, so the window runs to the next UTC midnight.
    expect(report?.searchParams.get("ending_at")).toBe(
      new Date((TODAY + 86_400) * 1000).toISOString(),
    );
    const usage = seen.find((url) =>
      url.pathname.endsWith("/usage_report/messages"),
    );
    expect(usage?.searchParams.getAll("group_by[]")).toEqual([
      "api_key_id",
      "workspace_id",
      "model",
      "service_tier",
      "context_window",
    ]);
  });

  test("a non-numeric amount fails rather than counting as zero", async () => {
    const { fetcher } = router({
      "/v1/organizations/workspaces": () => ({ data: [], has_more: false }),
      "/v1/organizations/api_keys": () => ({ data: [], has_more: false }),
      "/v1/organizations/analytics/cost": () => ({
        data: [
          {
            starting_at: new Date(TODAY * 1000).toISOString(),
            group: { workspace_id: null },
            cost: { amount: "n/a", currency: "USD" },
          },
        ],
        has_more: false,
        next_page: null,
      }),
      "/v1/organizations/usage_report/messages": emptyPage,
    });
    await expect(
      fetchAnthropicBilling({ adminKey: "k", now: NOW, fetcher }),
    ).rejects.toThrow("non-numeric amount");
  });
});

test("replays two paginated windows of closed Anthropic cost days", async () => {
  const { fetcher, seen } = router({
    "/v1/organizations/workspaces": emptyPage,
    "/v1/organizations/api_keys": emptyPage,
    "/v1/organizations/usage_report/messages": emptyPage,
    "/v1/organizations/analytics/cost": (url) => {
      const start = url.searchParams.get("starting_at");
      const page = url.searchParams.get("page");
      return {
        data: [
          {
            starting_at: start,
            group: { workspace_id: null },
            cost: { amount: page === null ? "100" : "25", currency: "USD" },
          },
        ],
        has_more: page === null,
        next_page: page === null ? start : null,
      };
    },
  });

  const result = await fetchAnthropicBilling({
    adminKey: "k",
    now: NOW,
    lookbackDays: 62,
    fetcher,
  });
  const windows = [
    ["2026-07-24T00:00:00.000Z", "2026-08-24T00:00:00.000Z"],
    ["2026-08-24T00:00:00.000Z", "2026-09-24T00:00:00.000Z"],
  ] as const;
  const requests = seen.filter((url) =>
    url.pathname.endsWith("/analytics/cost"),
  );
  expect(requests).toHaveLength(4);
  for (const [start, end] of windows) {
    const pages = requests.filter(
      (url) => url.searchParams.get("starting_at") === start,
    );
    expect(
      pages.map(({ searchParams }) => [
        searchParams.get("ending_at"),
        searchParams.get("page"),
      ]),
    ).toEqual([
      [end, null],
      [end, start],
    ]);
  }
  expect(result.daily.map((row) => [row.day, row.billed_usd])).toEqual([
    ["2026-07-24", 1.25],
    ["2026-08-24", 1.25],
  ]);
});

test("separates credits and historical free usage from billed charges and current gauges", async () => {
  const { fetcher } = router({
    "/v1/organization/projects": emptyPage,
    "/v1/organization/costs": usagePage([
      {
        project_id: null,
        amount: { value: 5, currency: "usd" },
        line_item: "usage",
      },
      {
        project_id: null,
        amount: { value: -3, currency: "usd" },
        line_item: "Credit",
      },
    ]),
    "/v1/organization/usage/completions": () => ({
      data: [
        { start_time: YESTERDAY, results: [splitUsage("unknown", {})] },
        {
          start_time: TODAY,
          results: [
            splitUsage("gpt-5.6-sol", { input_cached_tokens: 10 }),
            {
              ...splitUsage("gpt-5.6-luna", { input_cached_tokens: 5 }),
              service_tier: "incentivized-tier",
            },
            { ...splitUsage("gpt-5.6-sol", {}), service_tier: "default" },
          ],
        },
      ],
      has_more: false,
      next_page: null,
    }),
    "/v1/organization/usage/decisions": emptyPage,
  });
  const result = await fetchOpenAiBilling({ adminKey: "k", now: NOW, fetcher });
  expect(result.costs[0]?.todayUsd).toBe(5);
  expect(result.daily).toMatchObject([
    {
      billed_usd: 5,
      cost_observed: true,
      reported_credit_usd: 3,
      incentivized_by_model: { "gpt-5.6-sol": 110, "gpt-5.6-luna": 110 },
      incentive_observed: true,
      incentivized_flagship_tokens: 110,
      incentivized_mini_tokens: 110,
      savings_estimated: true,
    },
    {
      billed_usd: 0,
      cost_observed: false,
      incentivized_unclassified_tokens: 110,
      savings_estimated: false,
    },
  ]);
  expect(result.daily[0]?.incentivized_savings_usd).toBeGreaterThan(0);
  expect(result.tokens.some((row) => row.model === "unknown")).toBe(false);
});
