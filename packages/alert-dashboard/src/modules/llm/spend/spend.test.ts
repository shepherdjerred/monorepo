import { describe, expect, it } from "vitest";

import { positionOf } from "#modules/llm/workbench/finance.ts";
import type {
  FinanceDay,
  FinanceSummary,
  GroupedDailySpendRow,
  Plan,
  ProviderPosition,
} from "#modules/llm/reports/schema.ts";

import { billedSeries, dailyCashSeries } from "./cash-cadence.tsx";
import { billedFigure } from "./finance-strip.tsx";
import {
  GrantFormSchema,
  grantRequest,
  PlanFormSchema,
  planRequest,
  planToForm,
} from "./ledger-forms.ts";
import { formatDifference } from "./reconciliation.tsx";
import { tokensOf } from "./rollup.tsx";
import { latencySeries, tokenMixSeries } from "./usage-cadence.tsx";

const ZERO = {
  gross_catalog_usd: 0,
  gateway_api_usd: 0,
  complimentary_savings_usd: 0,
  provider_billed_usd: null,
  reconciliation_delta_usd: null,
  included_credit_available_usd: 0,
  included_credit_applied_usd: 0,
  included_credit_remaining_usd: 0,
  net_cash_api_usd: 0,
  subscription_fee_usd: 0,
  subscription_api_equiv_usd: 0,
  subscription_roi_multiplier: null,
};

function position(
  provider: string,
  gateway: number,
  billed: number | null,
): ProviderPosition {
  return {
    ...ZERO,
    provider,
    gateway_api_usd: gateway,
    provider_billed_usd: billed,
    plan: null,
    credits: [],
    complimentary_today: null,
  };
}

function summary(providers: ProviderPosition[]): FinanceSummary {
  return { since: "2026-12-01", until: "2026-12-16", total: ZERO, providers };
}

describe("billedFigure", () => {
  const openai = position("openai", 4, 5);
  const groq = position("groq", 1, null);

  it("is a floor that names who has not billed yet", () => {
    expect(billedFigure(summary([openai, groq]), undefined)).toMatchObject({
      value: "≥ $5.00",
      hint: "no complete bill yet: Groq",
    });
  });

  it("is unknown, not zero, without any bill", () => {
    expect(billedFigure(summary([openai, groq]), ["groq"]).value).toBe(
      "Unknown",
    );
  });

  it("ignores providers that had nothing to bill", () => {
    const idle = position("meta", 0, null);
    expect(billedFigure(summary([openai, idle]), undefined).value).toBe(
      "$5.00",
    );
  });
});

describe("positionOf", () => {
  const all = summary([
    { ...position("openai", 4, 5), net_cash_api_usd: 3 },
    { ...position("groq", 1, null), net_cash_api_usd: 1 },
    position("meta", 0, null),
  ]);

  it("adds the chosen providers and keeps an unknown bill unknown", () => {
    expect(positionOf(all, ["openai", "groq"])).toMatchObject({
      net_cash_api_usd: 4,
      provider_billed_usd: 5,
    });
    expect(positionOf(all, ["groq", "meta"])?.provider_billed_usd).toBeNull();
    expect(positionOf(all, ["xai"])).toBeUndefined();
    expect(positionOf(all, undefined)).toBe(all.total);
  });
});

const financeDay = (patch: Partial<FinanceDay>): FinanceDay => ({
  day: "2026-12-14",
  provider: "openai",
  gateway_api_usd: 2,
  provider_billed_usd: 3,
  is_complete: true,
  included_credit_applied_usd: 1,
  net_cash_api_usd: 2,
  ...patch,
});

describe("cash per day", () => {
  const days = ["2026-12-14", "2026-12-15", "2026-12-16"];
  const rows = [
    financeDay({}),
    financeDay({ day: "2026-12-16" }),
    financeDay({
      day: "2026-12-16",
      provider: "groq",
      provider_billed_usd: null,
      is_complete: false,
      net_cash_api_usd: -1,
    }),
  ];

  it("fills quiet days with zero and keeps a refund below it", () => {
    expect(
      dailyCashSeries(rows, days).map(({ name, points }) => [
        name,
        ...points.map(([, value]) => value),
      ]),
    ).toEqual([
      ["OpenAI", 2, 0, 2],
      ["Groq", 0, 0, -1],
    ]);
  });

  it("draws no bill for a day that some provider has not closed", () => {
    const [recorded, billed] = billedSeries(rows, days);
    expect(recorded?.points.map(([, value]) => value)).toEqual([2, 0, 4]);
    expect(billed?.points.map(([, value]) => value)).toEqual([3, 0]);
  });
});

describe("formatDifference", () => {
  it("tells unknown, none, more and less apart", () => {
    expect(
      [null, 0.001, 0.28, -3].map((value) => formatDifference(value)),
    ).toEqual(["Unknown", "None", "+$0.28", "−$3.00"]);
  });
});

function row(patch: Partial<GroupedDailySpendRow>): GroupedDailySpendRow {
  return {
    day: "2026-12-14",
    group_value: "anthropic",
    billing_mode: "api",
    request_count: 1,
    unpriced_request_count: 0,
    error_count: 0,
    fallback_count: 0,
    input_tokens: 100,
    cached_input_tokens: 0,
    cache_read_tokens: 300,
    cache_write_tokens: 50,
    output_tokens: 10,
    reasoning_tokens: 0,
    cache_hit_rate: 300 / 450,
    complimentary_discount_usd: 0,
    duration_ms_p50: null,
    duration_ms_p95: null,
    ttft_ms_p50: null,
    ttft_ms_p95: null,
    cache_savings_usd: 0,
    api_cost_usd: 1,
    subscription_equivalent_usd: 0,
    ...patch,
  };
}

describe("token counts", () => {
  const openai = row({
    group_value: "openai",
    input_tokens: 450,
    cached_input_tokens: 300,
    cache_read_tokens: 0,
  });

  it("count the same prompt alike, wherever the provider puts its cache", () => {
    expect(tokensOf(row({}))).toBe(460);
    expect(tokensOf(openai)).toBe(460);
  });

  it("split each day by cache use, with quiet days at zero", () => {
    const days = ["2026-12-14", "2026-12-15"];
    for (const rows of [[row({})], [openai]]) {
      expect(
        tokenMixSeries(rows, days).map(({ name, points }) => [
          name,
          ...points.map(([, value]) => value),
        ]),
      ).toEqual([
        ["From cache", 300, 0],
        ["Not cached", 100, 0],
        ["Written to cache", 50, 0],
        ["Output", 10, 0],
      ]);
    }
  });
});

describe("latencySeries", () => {
  it("leaves out days and modes without a reading", () => {
    const series = latencySeries(
      [
        row({ day: "2026-12-15", duration_ms_p95: 20 }),
        row({ duration_ms_p95: 10 }),
        row({ day: "2026-12-16" }),
        row({ billing_mode: "subscription" }),
      ],
      (entry) => entry.duration_ms_p95,
    );
    expect(series.map(({ name }) => name)).toEqual(["API"]);
    expect(series[0]?.points.map(([, value]) => value)).toEqual([10, 20]);
  });
});

describe("the ledger forms", () => {
  const plan: Plan = {
    provider: "xai",
    plan_name: "SuperGrok",
    monthly_fee_usd: 30,
    included_api_credit_usd: 25,
    credit_rollover: true,
    credit_ttl_months: 3,
    billing_cycle_day: 1,
    complimentary_flagship_daily_tokens: 0,
    complimentary_mini_daily_tokens: 0,
    updated_at: "2026-12-01T00:00:00Z",
  };

  it("keeps the stored credit life when credit does not roll over", () => {
    const form = planToForm(plan);
    expect(planRequest(form)).toMatchObject({ credit_ttl_months: 3 });
    expect(planRequest({ ...form, ttlMonths: "" })).toMatchObject({
      credit_ttl_months: null,
    });
    expect(planRequest({ ...form, rollover: false })).not.toHaveProperty(
      "credit_ttl_months",
    );
  });

  it("rejects blank and out-of-range numbers", () => {
    const form = planToForm(plan);
    for (const patch of [
      { fee: "" },
      { fee: "-1" },
      { cycleDay: "29" },
      { ttlMonths: "0" },
      { miniTokens: "1.5" },
    ]) {
      expect(PlanFormSchema.safeParse({ ...form, ...patch }).success).toBe(
        false,
      );
    }
  });

  it("makes credit last through its final UTC day", () => {
    const form = {
      kind: "promo",
      amount: "15",
      granted: "2026-12-16",
      expires: "2026-12-16",
      note: " Trial ",
    } as const;
    expect(grantRequest("xai", GrantFormSchema.parse(form))).toEqual({
      provider: "xai",
      grant_type: "promo",
      amount_usd: 15,
      granted_at: "2026-12-16T00:00:00Z",
      expires_at: "2026-12-16T23:59:59Z",
      note: "Trial",
    });
    expect(
      GrantFormSchema.safeParse({ ...form, expires: "2026-12-15" }).success,
    ).toBe(false);
  });
});
