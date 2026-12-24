import { describe, expect, it } from "vitest";

import type { GroupedDailySpendRow } from "#modules/llm/reports/schema.ts";

import { dailyCostSeries } from "./spend-cadence.tsx";

const DAYS = ["2026-12-14", "2026-12-15", "2026-12-16"];

function row(patch: Partial<GroupedDailySpendRow>): GroupedDailySpendRow {
  return {
    day: "2026-12-14",
    group_value: "openai",
    billing_mode: "api",
    request_count: 2,
    unpriced_request_count: 0,
    error_count: 0,
    fallback_count: 0,
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    cache_hit_rate: null,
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

describe("dailyCostSeries", () => {
  it("draws a quiet day as zero and a wholly unpriced day as a gap", () => {
    const [series] = dailyCostSeries(
      [row({}), row({ day: "2026-12-16", unpriced_request_count: 2 })],
      "api",
      DAYS,
    );
    expect(series?.points.map(([, value]) => value)).toEqual([1, 0]);
  });

  it("keeps the two billing modes apart and the provider order fixed", () => {
    const rows = [
      row({ group_value: "groq", api_cost_usd: 9 }),
      row({}),
      row({ billing_mode: "subscription", group_value: "anthropic" }),
    ];
    expect(dailyCostSeries(rows, "api", DAYS).map(({ name }) => name)).toEqual([
      "OpenAI",
      "Groq",
    ]);
  });
});
