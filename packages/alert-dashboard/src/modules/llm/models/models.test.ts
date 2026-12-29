import { describe, expect, it } from "vitest";

import type {
  CatalogModel,
  ObservedModel,
} from "#modules/llm/reports/schema.ts";

import { modelRows, unmappedModels } from "./model-rows.ts";
import { headlinePrice, pricePeriods, priceRows } from "./pricing.ts";

function entry(id: string, provider = "openai"): CatalogModel {
  return { id, provider, displayName: id, status: "current" };
}

function observed(
  model: string,
  requests: number,
  catalogId: string | null,
): ObservedModel {
  return {
    provider: "openai",
    model,
    last_seen_at: "2026-12-16T00:00:00Z",
    request_count: requests,
    error_count: 0,
    unpriced_request_count: catalogId === null ? requests : 0,
    fallback_count: 0,
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    cache_hit_rate: null,
    api_cost_usd: 0,
    subscription_equivalent_usd: 0,
    complimentary_discount_usd: 0,
    duration_ms_p50: null,
    duration_ms_p95: null,
    ttft_ms_p50: null,
    ttft_ms_p95: null,
    catalog_id: catalogId,
  };
}

describe("the catalog joined with use", () => {
  const report = {
    models: [entry("a"), entry("b", "xai")],
    observed_30d: [
      observed("a-2026", 2, "a"),
      observed("a", 5, "a"),
      observed("mystery", 9, null),
    ],
  };

  it("gathers every name of an entry and keeps unused entries", () => {
    const [first, second] = modelRows(report, undefined);
    expect(first?.requests).toBe(7);
    expect(first?.observed.map((row) => row.model)).toEqual(["a", "a-2026"]);
    expect(second).toMatchObject({ requests: 0, observed: [] });
  });

  it("filters by provider, and lists names that nothing matches", () => {
    expect(modelRows(report, ["xai"])).toHaveLength(1);
    expect(unmappedModels(report, undefined).map((row) => row.model)).toEqual([
      "mystery",
    ]);
    expect(unmappedModels(report, ["xai"])).toEqual([]);
  });
});

describe("prices", () => {
  it("writes each kind of price in its own unit", () => {
    expect(
      headlinePrice({ modality: "text", input: 5, output: 30, cacheRead: 0.5 }),
    ).toEqual({
      text: "$5.00 / $0.50 / $30.00",
      unit: "per 1M tokens",
      input: 5,
    });
    expect(
      headlinePrice({ modality: "audio_duration", perHourUsd: 0.111 }).text,
    ).toBe("$0.111 an hour");
    expect(headlinePrice({ modality: "free" }).text).toBe("Free");
  });

  it("does not call a missing price free", () => {
    expect(headlinePrice(null).text).toBe("No price");
    expect(headlinePrice({ modality: "text", input: 1, output: 2 }).text).toBe(
      "$1.00 / — / $2.00",
    );
  });

  it("lists nested prices, and fields that Hub does not know", () => {
    expect(
      priceRows({
        modality: "text",
        input: 5,
        cacheWriteByTtl: { "1h": 10 },
        serviceTierMultipliers: { batch: 0.5 },
        longContextSurcharge: { thresholdInputTokens: 272_000 },
        quantumDiscount: { rate: 0.1 },
      }),
    ).toEqual([
      { label: "Input", value: "$5.00 / 1M tokens" },
      { label: "Cache write, kept 1h", value: "$10.00 / 1M tokens" },
      { label: "Whole request, batch tier", value: "× 0.5" },
      { label: "Long prompt, above", value: "272,000 input tokens" },
      { label: "quantumDiscount.rate", value: "0.1" },
    ]);
  });

  it("titles a period by its days", () => {
    expect(
      pricePeriods([
        {
          effectiveFrom: "2026-08-21T00:00:00Z",
          effectiveUntil: "2026-12-01T00:00:00Z",
          pricing: { modality: "text", input: 4 },
        },
      ]),
    ).toEqual([
      {
        title: "Prices from 2026-08-21 until 2026-12-01 (UTC)",
        rows: [{ label: "Input", value: "$4.00 / 1M tokens" }],
      },
    ]);
  });
});
