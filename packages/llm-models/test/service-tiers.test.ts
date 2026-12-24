import { describe, expect, test } from "vitest";
import { costForTextUsage } from "#src/index.ts";
import type { ServiceTier } from "#src/pricing-schema.ts";

/**
 * USD per 1M tokens, copied from the Fast and Ultrafast tables at
 * https://developers.openai.com/api/docs/pricing: short-context input, output
 * and cached input, then long-context input, output and cached input.
 */
type Rates = readonly [number, number, number];
type PublishedRates = readonly [string, Rates, Rates?];

const FAST: readonly PublishedRates[] = [
  ["gpt-6.3-astra", [16, 80, 0.8], [32, 120, 1.6]],
  ["gpt-6.2-sol", [4, 20, 0.2], [8, 30, 0.4]],
  ["gpt-6.1-terra", [2, 10, 0.1], [4, 15, 0.2]],
  ["gpt-6-luna", [0.2, 1, 0.02], [0.4, 1.5, 0.04]],
  ["gpt-6.2-astra", [16, 80, 0.8], [32, 120, 1.6]],
  ["gpt-6-astra", [20, 100, 2], [40, 150, 4]],
  ["gpt-6.1-sol", [4, 20, 0.2], [8, 30, 0.4]],
  ["gpt-6-sol", [4, 20, 0.4], [8, 30, 0.8]],
  ["gpt-5.6-sol", [10, 60, 1], [20, 90, 2]],
  ["gpt-5.6-terra", [4, 24, 0.4], [8, 36, 0.8]],
  ["gpt-5.6-luna", [0.4, 2.4, 0.04], [0.8, 3.6, 0.08]],
  // OpenAI publishes no long-context Fast rate for GPT-5.5, so that column is
  // the catalog's estimate: 2.5x the Standard long-context rate.
  ["gpt-5.5", [12.5, 75, 1.25], [25, 112.5, 2.5]],
  ["gpt-5.4-mini", [1.5, 9, 0.15]],
];

const ULTRAFAST: readonly PublishedRates[] = [
  ["gpt-6.2-astra", [24, 120, 1.2], [48, 180, 2.4]],
  ["gpt-6.2-sol", [6, 30, 0.3], [12, 45, 0.6]],
  ["gpt-6-astra", [60, 300, 6], [120, 450, 12]],
  ["gpt-6.1-sol", [12, 60, 0.6], [24, 90, 1.2]],
];

const DURING_PROMO = "2027-03-01T07:59:59Z";
const AFTER_PROMO = "2027-03-01T08:00:00Z";

function expectPublishedRates(
  serviceTier: ServiceTier,
  [model, short, long]: PublishedRates,
): void {
  for (const [rates, tokens] of [
    [short, 100_000],
    [long, 1_000_000],
  ] as const) {
    if (rates === undefined) continue;
    const [input, output, cachedInput] = rates;
    const millions = tokens / 1_000_000;
    // Half of the input is cached, so all three rates are exercised at once.
    expect(
      costForTextUsage(model, {
        inputTokens: tokens,
        cachedInputTokens: tokens / 2,
        outputTokens: tokens,
        serviceTier,
        at: DURING_PROMO,
      }),
    ).toBeCloseTo(millions * (input / 2 + cachedInput / 2 + output), 9);
  }
}

describe("OpenAI service tiers", () => {
  for (const published of FAST) {
    test(`${published[0]} bills Fast at the published rates`, () => {
      expectPublishedRates("fast", published);
      // Priority is the former name of Fast; older models still report it.
      expectPublishedRates("priority", published);
    });
  }

  for (const published of ULTRAFAST) {
    test(`${published[0]} bills Ultrafast at the published rates`, () => {
      expectPublishedRates("ultrafast", published);
    });
  }

  test("GPT-5.5 bills Standard, Batch and Flex at the published rates", () => {
    expectPublishedRates("standard", ["gpt-5.5", [5, 30, 0.5], [10, 45, 1]]);
    for (const discounted of ["batch", "flex"] as const) {
      expectPublishedRates(discounted, [
        "gpt-5.5",
        [2.5, 15, 0.25],
        [5, 22.5, 0.5],
      ]);
    }
  });

  test("GPT-6.2 Ultrafast doubles when the promotion ends", () => {
    const usage = {
      inputTokens: 100_000,
      outputTokens: 0,
      serviceTier: "ultrafast",
    } as const;
    for (const [model, promo, regular] of [
      ["gpt-6.2-astra", 2.4, 4.8],
      ["gpt-6.2-sol", 0.6, 1.2],
    ] as const) {
      expect(
        costForTextUsage(model, { ...usage, at: DURING_PROMO }),
      ).toBeCloseTo(promo, 9);
      expect(
        costForTextUsage(model, { ...usage, at: AFTER_PROMO }),
      ).toBeCloseTo(regular, 9);
      // The promotion changes Ultrafast only.
      for (const serviceTier of ["standard", "fast", "batch"] as const) {
        expect(
          costForTextUsage(model, { ...usage, serviceTier, at: DURING_PROMO }),
        ).toBe(
          costForTextUsage(model, { ...usage, serviceTier, at: AFTER_PROMO }),
        );
      }
    }
  });

  test("a model without a published premium rate stays unpriced", () => {
    const usage = { inputTokens: 1000, outputTokens: 0 };
    for (const [model, serviceTier] of [
      ["gpt-6.3-astra", "ultrafast"],
      ["gpt-5.4-nano", "fast"],
      ["text-embedding-3-small", "fast"],
    ] as const) {
      expect(
        costForTextUsage(model, { ...usage, serviceTier }),
      ).toBeUndefined();
    }
  });
});
