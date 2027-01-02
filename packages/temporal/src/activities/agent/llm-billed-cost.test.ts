import { afterEach, describe, expect, test, vi } from "vitest";
import {
  llmBilledCostUsd,
  llmBilledProjectCapUsd,
  llmBilledKeyCostUsd,
  llmBilledKeyTokens,
  llmBilledReconciliationLastSuccessTimestampSeconds,
  llmBilledTokens,
  register,
} from "#observability/metrics.ts";
import { llmBilledCostActivities } from "./llm-billed-cost.ts";

const billingMocks = vi.hoisted(() => ({
  fetchOpenAiBilling: vi.fn(),
  fetchOpenAiProjectCaps: vi.fn(),
  fetchAnthropicBilling: vi.fn(),
}));

vi.mock("@temporalio/activity", () => ({
  Context: {
    current: () => ({ cancellationSignal: new AbortController().signal }),
  },
}));

vi.mock("#shared/llm-billing/openai.ts", () => ({
  fetchOpenAiBilling: billingMocks.fetchOpenAiBilling,
  fetchOpenAiProjectCaps: billingMocks.fetchOpenAiProjectCaps,
}));

vi.mock("#shared/llm-billing/anthropic.ts", () => ({
  fetchAnthropicBilling: billingMocks.fetchAnthropicBilling,
}));

const warnings = () =>
  register.getSingleMetricAsString("llm_subscription_credit_warning");

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  llmBilledReconciliationLastSuccessTimestampSeconds.reset();
});

test("weekly replay sends provider rows and counts only the latest balance per account", async () => {
  vi.stubEnv("OPENAI_ADMIN_KEY", "test-openai-key");
  vi.stubEnv("ANTHROPIC_ADMIN_API_KEY", "test-anthropic-key");
  vi.stubEnv("LLM_GATEWAY_URL", "https://gateway.example");
  vi.stubEnv("LLM_GATEWAY_BILLING_INGEST_TOKEN", "test-billing-token");
  const day = {
    day: "2026-11-18",
    account_id: "project",
    account_name: "Gateway",
    account_status: "active",
    billed_usd: 13.25,
    is_complete: false,
  };
  billingMocks.fetchOpenAiBilling.mockResolvedValueOnce({
    daily: [day],
    costs: [],
    tokens: [],
    inputSplit: [],
  });
  billingMocks.fetchAnthropicBilling.mockResolvedValueOnce({
    daily: [],
    costs: [],
    keyCosts: [],
    keyTokens: [],
  });
  billingMocks.fetchOpenAiProjectCaps.mockResolvedValueOnce([]);
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        written: 1,
        signals: [
          {
            provider: "openai",
            at_risk: true,
            using_purchased: false,
            stale: false,
            needs_observation: false,
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json([
        {
          provider: "openai",
          account_id: "org",
          observed_at: "2026-11-20T01:00:00Z",
          difference_usd: 18,
        },
        {
          provider: "openai",
          account_id: "org",
          observed_at: "2026-11-21T01:00:00Z",
          difference_usd: null,
        },
        {
          provider: "google",
          account_id: "billing",
          observed_at: "2026-11-21T01:00:00Z",
          difference_usd: 25,
        },
      ]),
    );
  vi.stubGlobal("fetch", fetchMock);

  await expect(
    llmBilledCostActivities.reconcileLlmBilledCost(62),
  ).resolves.toMatchObject({
    balances: { comparable: 1, discrepant: 1, unknown: 1 },
  });
  expect(await warnings()).toMatch(/reason="at_risk"[^\n]* 1/u);
  expect(await warnings()).toMatch(/reason="using_purchased"[^\n]* 0/u);
  expect(billingMocks.fetchOpenAiBilling).toHaveBeenCalledWith(
    expect.objectContaining({ lookbackDays: 62 }),
  );
  expect(billingMocks.fetchAnthropicBilling).toHaveBeenCalledWith(
    expect.objectContaining({ lookbackDays: 62 }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    new URL("https://gateway.example/internal/v1/billing/reconcile"),
    expect.objectContaining({
      body: JSON.stringify({ provider: "openai", rows: [day] }),
      redirect: "error",
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    new URL("https://gateway.example/internal/v1/billing/balance-snapshots"),
    expect.objectContaining({ method: "GET" }),
  );
});

describe("reconcileLlmBilledCost", () => {
  test("publishes each successful provider independently and retains failed feeds", async () => {
    vi.stubEnv("OPENAI_ADMIN_KEY", "test-openai-key");
    vi.stubEnv("ANTHROPIC_ADMIN_API_KEY", "test-anthropic-key");
    billingMocks.fetchOpenAiProjectCaps.mockResolvedValue([
      {
        projectId: "proj_renovate",
        account: "Temporal / renovate-enrichment",
        capUsd: 30,
      },
      {
        projectId: "proj_scout_1",
        account: "Scout for LoL",
        capUsd: 20,
      },
      {
        projectId: "proj_scout_2",
        account: "Scout for LoL",
        capUsd: 10,
      },
    ]);

    const anthropicCost = {
      provider: "anthropic" as const,
      accountId: "wrkspc_partial",
      account: "partial-anthropic-test",
      archived: false,
      todayUsd: 2.5,
      trailingSevenDaysUsd: 10,
      monthToDateUsd: 42,
    };
    const anthropicKeyCost = {
      provider: "anthropic" as const,
      account: "partial-anthropic-test",
      apiKey: "hermes",
      model: "claude-opus-5-5",
      serviceTier: "standard",
      contextWindow: "200k-1M",
      todayUsd: 2.5,
      trailingSevenDaysUsd: 10,
    };
    const anthropicKeyToken = {
      provider: "anthropic" as const,
      account: "partial-anthropic-test",
      apiKey: "hermes",
      model: "claude-opus-5-5",
      serviceTier: "standard",
      contextWindow: "200k-1M",
      type: "cache_read" as const,
      tokens: 1_000_000,
    };
    billingMocks.fetchOpenAiBilling.mockRejectedValueOnce(
      new Error("OpenAI billing unavailable"),
    );
    billingMocks.fetchAnthropicBilling.mockResolvedValueOnce({
      costs: [anthropicCost],
      daily: [],
      keyCosts: [anthropicKeyCost],
      keyTokens: [anthropicKeyToken],
    });

    await expect(
      llmBilledCostActivities.reconcileLlmBilledCost(),
    ).rejects.toThrow(
      "openai billing reconciliation failed: OpenAI billing unavailable",
    );

    const anthropicLastSuccess = await providerLastSuccess("anthropic");
    expect(anthropicLastSuccess).toBeGreaterThan(0);
    expect(await providerLastSuccess("openai")).toBeUndefined();
    const capMetric = await llmBilledProjectCapUsd.get();
    expect(capMetric.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: 30,
          labels: {
            provider: "openai",
            account_id: "proj_renovate",
            account: "Temporal / renovate-enrichment",
            cap_status: "api-managed",
          },
        }),
        expect.objectContaining({
          value: 20,
          labels: {
            provider: "openai",
            account_id: "proj_scout_1",
            account: "Scout for LoL",
            cap_status: "api-managed",
          },
        }),
        expect.objectContaining({
          value: 10,
          labels: {
            provider: "openai",
            account_id: "proj_scout_2",
            account: "Scout for LoL",
            cap_status: "api-managed",
          },
        }),
      ]),
    );
    expect(await costValue("anthropic", anthropicCost.account, "today")).toBe(
      anthropicCost.todayUsd,
    );
    expect(await costValue("anthropic", anthropicCost.account, "mtd")).toBe(
      anthropicCost.monthToDateUsd,
    );
    const keyCostMetric = await llmBilledKeyCostUsd.get();
    expect(
      keyCostMetric.values.find(
        (v) =>
          v.labels.api_key === "hermes" &&
          v.labels.context_window === "200k-1M" &&
          v.labels.window === "7d",
      )?.value,
    ).toBe(10);
    const keyTokenMetric = await llmBilledKeyTokens.get();
    expect(
      keyTokenMetric.values.find(
        (v) => v.labels.api_key === "hermes" && v.labels.type === "cache_read",
      )?.value,
    ).toBe(1_000_000);

    const openAiCost = {
      provider: "openai" as const,
      accountId: "proj_partial",
      account: "partial-openai-test",
      archived: false,
      todayUsd: 3.75,
      trailingSevenDaysUsd: 15,
      monthToDateUsd: 25,
    };
    const openAiToken = {
      provider: "openai" as const,
      account: openAiCost.account,
      model: "gpt-5.6-luna",
      serviceTier: "default",
      type: "input" as const,
      tokens: 120,
    };
    billingMocks.fetchOpenAiBilling.mockResolvedValueOnce({
      costs: [openAiCost],
      daily: [],
      tokens: [openAiToken],
      inputSplit: [
        { ...openAiToken, source: "completions", type: "cached", tokens: 40 },
      ],
    });
    billingMocks.fetchAnthropicBilling.mockRejectedValueOnce(
      new Error("Anthropic billing unavailable"),
    );

    await expect(
      llmBilledCostActivities.reconcileLlmBilledCost(),
    ).rejects.toThrow(
      "anthropic billing reconciliation failed: Anthropic billing unavailable",
    );

    expect(await providerLastSuccess("openai")).toBeGreaterThan(0);
    expect(await providerLastSuccess("anthropic")).toBe(anthropicLastSuccess);
    expect(await costValue("openai", openAiCost.account, "today")).toBe(
      openAiCost.todayUsd,
    );
    expect(await costValue("anthropic", anthropicCost.account, "today")).toBe(
      anthropicCost.todayUsd,
    );
    expect(await tokenValue(openAiToken.account, openAiToken.model)).toBe(
      openAiToken.tokens,
    );
    // The split has its own metric, so the token metric keeps its series.
    const billed = await llmBilledTokens.get();
    expect(billed.values).toHaveLength(1);
    const split = await register
      .getSingleMetric("llm_billed_input_token_split")
      ?.get();
    expect(split?.values).toEqual([
      {
        labels: {
          provider: "openai",
          account: openAiToken.account,
          model: openAiToken.model,
          service_tier: "default",
          source: "completions",
          type: "cached",
        },
        value: 40,
      },
    ]);
  });
});

test("reconcileLlmBilledCost surfaces nested provider and project-cap inner error causes in AggregateError message", async () => {
  vi.stubEnv("OPENAI_ADMIN_KEY", "test-openai-key");
  vi.stubEnv("ANTHROPIC_ADMIN_API_KEY", "test-anthropic-key");
  billingMocks.fetchOpenAiProjectCaps.mockRejectedValueOnce(
    new Error("OpenAI spend_limit HTTP 429 rate limited"),
  );
  billingMocks.fetchOpenAiBilling.mockRejectedValueOnce(
    new Error("OpenAI costs API returned HTTP 503", {
      cause: new Error("upstream connect reset"),
    }),
  );
  billingMocks.fetchAnthropicBilling.mockResolvedValueOnce({
    costs: [],
    daily: [],
    keyCosts: [],
    keyTokens: [],
  });

  await expect(
    llmBilledCostActivities.reconcileLlmBilledCost(),
  ).rejects.toThrow(
    "LLM billing reconciliation incomplete (OpenAI project cap reconciliation failed: OpenAI spend_limit HTTP 429 rate limited; openai billing reconciliation failed: OpenAI costs API returned HTTP 503: upstream connect reset)",
  );
});

async function providerLastSuccess(
  provider: "openai" | "anthropic",
): Promise<number | undefined> {
  const metric = await llmBilledReconciliationLastSuccessTimestampSeconds.get();
  return metric.values.find((value) => value.labels.provider === provider)
    ?.value;
}

async function costValue(
  provider: "openai" | "anthropic",
  account: string,
  window: "today" | "7d" | "mtd",
): Promise<number | undefined> {
  const metric = await llmBilledCostUsd.get();
  return metric.values.find(
    (value) =>
      value.labels.provider === provider &&
      value.labels.account === account &&
      value.labels.window === window,
  )?.value;
}

async function tokenValue(
  account: string,
  model: string,
): Promise<number | undefined> {
  const metric = await llmBilledTokens.get();
  return metric.values.find(
    (value) =>
      value.labels.provider === "openai" &&
      value.labels.account === account &&
      value.labels.model === model,
  )?.value;
}
