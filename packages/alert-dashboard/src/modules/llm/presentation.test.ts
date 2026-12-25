import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import {
  billingModeLabel,
  computeRecommendedHarness as recommendHarness,
  formatInt,
  formatPercent,
  formatResetCountdown,
  formatUsd,
  providerTitle,
  sortQuotasByPriority,
} from "./presentation.ts";
import type {
  DailySpendRow,
  KillSwitch,
  ProviderPriority,
  QuotaSnapshot,
  SpendSummaryRow,
  TraceArchiveRow,
} from "./schema.ts";
import { formatTraceCost } from "./trace-cost.ts";
import {
  buildDailySpendSeries,
  formatSpendTotal,
  spendHint,
  spendRowTotal,
  summarizeSpendMetrics,
} from "./spend-presentation.ts";

const NOW_ISO = "2026-12-16T06:00:00Z";
const NOW_MS = Temporal.Instant.from(NOW_ISO).epochMilliseconds;

function computeRecommendedHarness(
  quotas: readonly QuotaSnapshot[],
  priorities: readonly ProviderPriority[],
  killSwitches: readonly KillSwitch[],
) {
  return recommendHarness(quotas, priorities, killSwitches, NOW_MS);
}

function makeQuota(
  provider: QuotaSnapshot["provider"],
  sourceCli: string,
  fiveHourPct: number | null,
  extraWindows: QuotaSnapshot["windows"] = [],
): QuotaSnapshot {
  return {
    provider,
    account_key: `personal-${sourceCli}`,
    source_cli: sourceCli,
    host: "macbook",
    plan_tier: "Pro",
    credits_balance: null,
    captured_at: NOW_ISO,
    windows: [
      {
        window_id: "5h",
        window_label: "5-hour session",
        window_kind: "rolling",
        used_percent: fiveHourPct,
        resets_at: "2026-12-16T08:30:00Z",
      },
      ...extraWindows,
    ],
  };
}

function makePriority(
  provider: ProviderPriority["provider"],
  priority: number,
): ProviderPriority {
  return { provider, priority, updated_at: NOW_ISO };
}

function makeKillSwitch(
  scope: KillSwitch["scope"],
  target: string,
  active: boolean,
): KillSwitch {
  return {
    id: "11111111-1111-4111-8111-111111111101",
    scope,
    target,
    reason: "test",
    active,
    updated_at: NOW_ISO,
  };
}

function makeTrace(overrides: Partial<TraceArchiveRow>): TraceArchiveRow {
  return {
    trace_id: "aaaa1111bbbb2222cccc3333dddd4444",
    span_id: "1000000000000001",
    parent_span_id: null,
    billing_mode: "api",
    provider: "openai",
    model: "gpt-5.4",
    caller: "scout-for-lol",
    host: "k8s-worker-01",
    session_id: "sess-1",
    subject_kind: null,
    subject_id: null,
    archive_bucket: "llm-archive",
    archive_key: "llm-archive/v1/2026/12/16/trace/span.json.gz",
    sha256: "a".repeat(64),
    compressed_bytes: 500,
    uncompressed_bytes: 1500,
    input_tokens: 1_000_000,
    output_tokens: 0,
    cost_usd: 1.5,
    status_code: 200,
    started_at: "2026-12-16T05:00:00Z",
    ...overrides,
  };
}

describe("llm presentation helpers", () => {
  it("formats provider titles, billing modes, numbers, percentages, and USD amounts", () => {
    expect(providerTitle("anthropic")).toBe("Anthropic");
    expect(providerTitle("openai")).toBe("OpenAI");
    expect(providerTitle("xai")).toBe("xAI");
    expect(providerTitle("custom-local")).toBe("Custom Local");

    expect(billingModeLabel("api")).toBe("API");
    expect(billingModeLabel("subscription")).toBe("SUB");

    expect(formatUsd(14.82)).toBe("$14.82");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.0008)).toBe("$0.0008");
    expect(formatInt(184_200)).toBe("184,200");
    expect(formatPercent(42.5)).toBe("42.5%");
    expect(formatPercent(31)).toBe("31%");
    expect(formatPercent(null)).toBe("—");
  });

  it("keeps recorded trace costs and distinguishes unavailable pricing from zero", () => {
    expect(formatTraceCost(makeTrace({}))).toBe("$1.50 API cost");
    expect(
      formatTraceCost(makeTrace({ cost_usd: 0, cost_basis: "not_applicable" })),
    ).toBe("No charge");
    expect(
      formatTraceCost(
        makeTrace({ billing_mode: "subscription", cost_usd: 0.00001 }),
      ),
    ).toBe("<$0.0001 API equiv.");
    expect(formatTraceCost(makeTrace({ cost_usd: 0 }))).toBe(
      "API cost unavailable",
    );
    expect(
      formatTraceCost(
        makeTrace({
          billing_mode: "subscription",
          cost_usd: 0,
        }),
      ),
    ).toBe("API equivalent unavailable");
    expect(
      formatTraceCost(
        makeTrace({
          billing_mode: "subscription",
          cost_usd: 0,
          cost_basis: "provider_reported",
        }),
      ),
    ).toBe("$0.00 API equiv.");
    expect(
      formatTraceCost(
        makeTrace({
          billing_mode: "subscription",
          cost_usd: 0.0004,
          cost_basis: "api_equivalent",
        }),
      ),
    ).toBe("$0.0004 est. API equiv.");
    expect(
      formatTraceCost(
        makeTrace({
          cost_usd: 0,
          input_tokens: 0,
          cost_basis: "unknown",
        }),
      ),
    ).toBe("API cost unavailable");
    expect(formatTraceCost(makeTrace({ cost_usd: 0, input_tokens: 0 }))).toBe(
      "$0.00 API cost",
    );
  });

  it("formats reset countdowns cleanly", () => {
    const nowMs = Temporal.Instant.from(
      "2026-12-16T06:00:00Z",
    ).epochMilliseconds;
    expect(formatResetCountdown("2026-12-16T08:55:00Z", nowMs)).toBe(
      "in 2h 55m",
    );
    expect(formatResetCountdown("2026-12-18T12:00:00Z", nowMs)).toBe(
      "in 2d 6h",
    );
    expect(formatResetCountdown("2026-12-16T06:00:20Z", nowMs)).toBe("in <1m");
    expect(formatResetCountdown("2026-12-16T05:59:00Z", nowMs)).toBe(
      "Resetting",
    );
    expect(formatResetCountdown(null, nowMs)).toBe("—");
  });

  it("sorts quota snapshots by Herdr priority", () => {
    const quotas = [
      makeQuota("xai", "grok", 15),
      makeQuota("anthropic", "claude", 42),
      makeQuota("openai", "codex", 64),
    ];
    const priorities = [
      makePriority("openai", 1),
      makePriority("anthropic", 2),
      makePriority("xai", 3),
    ];
    const sorted = sortQuotasByPriority(quotas, priorities);
    expect(sorted.map((q) => q.provider)).toEqual([
      "openai",
      "anthropic",
      "xai",
    ]);
  });

  it("picks the recommended harness with lowest 5h usage among eligible non-killed #1..#5 providers", () => {
    const quotas = [
      makeQuota("anthropic", "claude", 42.5),
      makeQuota("openai", "codex", 64),
      makeQuota("google", "agy", 22),
      makeQuota("xai", "grok", 15),
      makeQuota("meta", "muse", 5),
    ];
    const priorities = [
      makePriority("anthropic", 1),
      makePriority("openai", 2),
      makePriority("google", 3),
      makePriority("xai", 5),
      makePriority("meta", 6),
    ];

    // xai (#5) has 15%, lowest among #1..#5
    expect(computeRecommendedHarness(quotas, priorities, [])).toMatchObject({
      provider: "xai",
      sourceCli: "grok",
      usedPercent: 15,
      priority: 5,
    });

    // Kill-switching xai skips it and selects google (#3, 22%)
    expect(
      computeRecommendedHarness(quotas, priorities, [
        makeKillSwitch("provider", "xai", true),
      ]),
    ).toMatchObject({
      provider: "google",
      sourceCli: "agy",
      usedPercent: 22,
      priority: 3,
    });

    // Global kill-switch halts all harnesses
    expect(
      computeRecommendedHarness(quotas, priorities, [
        makeKillSwitch("global", "all", true),
      ]),
    ).toBeNull();
  });

  it("applies high-utilization gate and breaks equal-usage ties by Herdr priority", () => {
    const quotas = [
      makeQuota("anthropic", "claude", 94),
      makeQuota("openai", "codex", 35),
      makeQuota("google", "agy", 35),
    ];
    const priorities = [
      makePriority("anthropic", 1),
      makePriority("openai", 2),
      makePriority("google", 3),
    ];

    // anthropic is gated (>= 90%), openai and google tie at 35% -> openai (#2) wins
    expect(computeRecommendedHarness(quotas, priorities, [])).toMatchObject({
      provider: "openai",
      priority: 2,
      usedPercent: 35,
    });

    // When all providers exceed high-utilization gate, returns null
    const allHigh = [
      makeQuota("anthropic", "claude", 92),
      makeQuota("openai", "codex", 95),
    ];
    expect(computeRecommendedHarness(allHigh, priorities, [])).toBeNull();
  });
});

describe("computeRecommendedHarness edge cases", () => {
  it("does not reuse a primary quota reading after its reset boundary", () => {
    const quotas = [
      makeQuota("anthropic", "claude", 18, [
        {
          window_id: "7d_all",
          window_label: "7-day all models",
          window_kind: "rolling",
          used_percent: 25,
          resets_at: "2026-12-20T06:00:00Z",
        },
      ]),
    ];
    const priorities = [makePriority("anthropic", 1)];
    const reset = Temporal.Instant.from(
      "2026-12-16T08:30:00Z",
    ).epochMilliseconds;
    expect(recommendHarness(quotas, priorities, [], reset - 1)).toMatchObject({
      provider: "anthropic",
      usedPercent: 18,
    });
    expect(recommendHarness(quotas, priorities, [], reset)).toBeNull();
  });

  it("normalizes provider kill-switch targets case-insensitively and handles missing, null, expired, and high weekly windows", () => {
    const priorities = [
      makePriority("anthropic", 1),
      makePriority("openai", 2),
      makePriority("google", 3),
      makePriority("xai", 4),
    ];

    // Case-insensitive + whitespace-padded kill-switch target
    const caseKilled = computeRecommendedHarness(
      [makeQuota("xai", "grok", 10), makeQuota("google", "agy", 25)],
      priorities,
      [makeKillSwitch("provider", " XAI ", true)],
    );
    expect(caseKilled).toMatchObject({ provider: "google", usedPercent: 25 });

    // Snapshot with empty windows or null primary used_percent is skipped instead of defaulting to 0%
    const emptyAndNull = computeRecommendedHarness(
      [
        { ...makeQuota("anthropic", "claude", 5), windows: [] },
        makeQuota("openai", "codex", null),
        makeQuota("google", "agy", 30),
      ],
      priorities,
      [],
    );
    expect(emptyAndNull).toMatchObject({ provider: "google", usedPercent: 30 });

    // Expired reset window (resets_at <= captured_at) is ignored before checking utilization gates
    const withExpiredHighWindow = makeQuota("anthropic", "claude", 18, [
      {
        window_id: "7d_expired",
        window_label: "7-day previous",
        window_kind: "rolling",
        used_percent: 100,
        resets_at: NOW_ISO,
      },
    ]);
    expect(
      computeRecommendedHarness(
        [withExpiredHighWindow, makeQuota("openai", "codex", 40)],
        priorities,
        [],
      ),
    ).toMatchObject({ provider: "anthropic", usedPercent: 18 });

    // Non-primary weekly window at 95% or 100% excludes the snapshot
    const highWeekly95 = makeQuota("anthropic", "claude", 10, [
      {
        window_id: "7d_all",
        window_label: "7-day all models",
        window_kind: "rolling",
        used_percent: 95,
        resets_at: "2026-12-20T06:00:00Z",
      },
    ]);
    const highWeekly100 = makeQuota("openai", "codex", 12, [
      {
        window_id: "7d_all",
        window_label: "7-day all models",
        window_kind: "rolling",
        used_percent: 100,
        resets_at: "2026-12-20T06:00:00Z",
      },
    ]);
    expect(
      computeRecommendedHarness(
        [highWeekly95, highWeekly100, makeQuota("google", "agy", 45)],
        priorities,
        [],
      ),
    ).toMatchObject({ provider: "google", usedPercent: 45 });
  });
});

describe("LLM spend presentation", () => {
  it("summarizes spend metrics and builds daily spend series", () => {
    const spendRows: SpendSummaryRow[] = [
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
        total_input_tokens: 1_000_000,
        total_output_tokens: 0,
        request_count: 58,
      },
    ];
    const traces: TraceArchiveRow[] = [
      makeTrace({
        billing_mode: "api",
        cost_usd: 1.25,
        started_at: "2026-12-15T10:00:00Z",
      }),
      makeTrace({
        billing_mode: "subscription",
        provider: "anthropic",
        input_tokens: 1_000_000,
        output_tokens: 0,
        cost_usd: 0,
        started_at: "2026-12-15T14:00:00Z",
      }),
      makeTrace({
        billing_mode: "api",
        cost_usd: 2.5,
        started_at: "2026-12-16T04:00:00Z",
      }),
      makeTrace({
        billing_mode: "subscription",
        cost_usd: 0,
        cost_basis: "catalog",
        started_at: "2026-12-16T04:30:00Z",
      }),
    ];

    const dailyRows: DailySpendRow[] = [
      {
        day: "2026-12-15",
        provider: "openai",
        billing_mode: "api",
        cost_usd: 1.25,
        input_tokens: 1000,
        output_tokens: 100,
        request_count: 1,
      },
      {
        day: "2026-12-15",
        provider: "anthropic",
        billing_mode: "subscription",
        cost_usd: 0,
        input_tokens: 1_000_000,
        output_tokens: 0,
        request_count: 1,
      },
      {
        day: "2026-12-16",
        provider: "openai",
        billing_mode: "api",
        cost_usd: 2.5,
        input_tokens: 1000,
        output_tokens: 100,
        request_count: 1,
      },
      {
        day: "2026-12-16",
        provider: "anthropic",
        billing_mode: "subscription",
        cost_usd: 0,
        input_tokens: 1000,
        output_tokens: 100,
        request_count: 1,
        unpriced_request_count: 0,
      },
      {
        day: "2026-12-17",
        provider: "meta",
        billing_mode: "subscription",
        cost_usd: 0.0047,
        input_tokens: 1000,
        output_tokens: 100,
        request_count: 2,
        unpriced_request_count: 1,
      },
    ];
    const summary = summarizeSpendMetrics(spendRows, traces);
    expect(summary.api.costUsd).toBeCloseTo(14.82);
    expect(summary.subscription.unpricedRequestCount).toBe(58);
    expect(formatSpendTotal(summary.subscription)).toBe("Unavailable");
    expect(summary.totalRequests).toBe(192);
    expect(summary.activeWorkloads).toBe(2);

    const series = buildDailySpendSeries(dailyRows);
    expect(series).toHaveLength(2);
    expect(series[0]?.name).toBe("API Cash Spend");
    expect(series[1]?.name).toBe("Subscription API Equivalent");
    expect(series[1]?.unpricedRequestCount).toBe(2);

    const dec15Sec =
      Temporal.Instant.from("2026-12-15T00:00:00Z").epochMilliseconds / 1000;
    const dec16Sec =
      Temporal.Instant.from("2026-12-16T00:00:00Z").epochMilliseconds / 1000;
    const dec17Sec =
      Temporal.Instant.from("2026-12-17T00:00:00Z").epochMilliseconds / 1000;
    expect(series[0]?.points).toEqual([
      [dec15Sec, 1.25],
      [dec16Sec, 2.5],
    ]);
    expect(series[1]?.points).toEqual([
      [dec16Sec, 0],
      [dec17Sec, 0.0047],
    ]);
  });
});

it("reports explicitly unpriced rollup requests without replacing the recorded totals", () => {
  const row: SpendSummaryRow = {
    caller: "hermes",
    provider: "anthropic",
    billing_mode: "subscription",
    total_cost_usd: 0.05,
    total_input_tokens: 42_000,
    total_output_tokens: 1000,
    request_count: 3,
    unpriced_request_count: 1,
  };
  const partial = spendRowTotal(row);
  expect(formatSpendTotal(partial)).toBe("$0.05");
  expect(spendHint(partial, "Recorded amount")).toBe(
    "Recorded amount · 1 request unpriced",
  );
  const zero = spendRowTotal({
    ...row,
    total_cost_usd: 0,
    unpriced_request_count: 0,
  });
  expect(formatSpendTotal(zero)).toBe("$0.00");
});
