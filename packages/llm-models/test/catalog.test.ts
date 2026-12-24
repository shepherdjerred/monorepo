import { describe, expect, test } from "vitest";
import {
  CatalogSchema,
  MODELS,
  ModelEntrySchema,
  PricingOnlyModelError,
  allModelIds,
  assertModelId,
  costForAudioDuration,
  costForAudioGeneration,
  costForDecisionUsage,
  costForTextUsage,
  costForTextUsageByTurn,
  costForTextUsageInCatalog,
  getModel,
  getNativeRoute,
  getPerTokenPricing,
  getPricing,
  isModelId,
  modelIdForNativeRoute,
  modelsByProvider,
  nativeRouteEndpoints,
  requireNativeRoute,
  resolvePricing,
} from "#src/index.ts";
import {
  computeAudioDurationCost,
  computeAudioGenerationCost,
} from "#src/pricing.ts";

describe("catalog integrity", () => {
  test("loads and validates (import would throw otherwise)", () => {
    expect(allModelIds().length).toBeGreaterThan(0);
  });

  test("pricing aliases cannot shadow canonical IDs or another alias", () => {
    const neon = getModel("gemini-4-neon");
    const hydrogen = getModel("gemini-4-hydrogen");
    if (neon === undefined || hydrogen === undefined) {
      throw new Error("Gemini catalog models missing");
    }
    expect(
      CatalogSchema.safeParse({
        [neon.id]: { ...neon, pricingAliases: [hydrogen.id] },
        [hydrogen.id]: hydrogen,
      }).success,
    ).toBe(false);
    expect(
      CatalogSchema.safeParse({
        [neon.id]: { ...neon, pricingAliases: ["gemini-test-alias"] },
        [hydrogen.id]: { ...hydrogen, pricingAliases: ["gemini-test-alias"] },
      }).success,
    ).toBe(false);
  });

  test("every key equals its entry.id", () => {
    for (const [key, entry] of Object.entries(MODELS)) {
      expect(entry.id).toBe(key);
    }
  });

  test("all three providers are represented", () => {
    expect(modelsByProvider("openai").length).toBeGreaterThan(0);
    expect(modelsByProvider("anthropic").length).toBeGreaterThan(0);
    expect(modelsByProvider("google").length).toBeGreaterThan(0);
  });

  test("contains the active models we use across all providers", () => {
    const required = [
      // OpenAI
      "gpt-5.5",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.4-mini",
      "gpt-5.4-nano",
      "text-embedding-3-small",
      // Anthropic
      "claude-fable-5-2",
      "claude-fable-5-1",
      "claude-opus-5-6",
      "claude-opus-5-5",
      "claude-sonnet-5-6",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-opus-4-8",
      "claude-sonnet-4-6",
      "claude-haiku-4-5",
      "claude-haiku-4-5-20251001",
      // Google
      "gemini-3-pro-image-preview",
      "gemini-3.1-flash-image-preview",
      "gemini-2.5-flash-image",
    ];
    for (const id of required) {
      expect(isModelId(id)).toBe(true);
    }
  });

  test("current and preview models have explicit native routes", () => {
    for (const model of Object.values(MODELS)) {
      expect(model.capabilities.inputModalities.length).toBeGreaterThan(0);
      expect(model.capabilities.outputModalities.length).toBeGreaterThan(0);
      if (model.pricingOnly === true) {
        expect(model.routes).toEqual({});
      } else if (model.status !== "deprecated") {
        expect(model.routes.native).toBeDefined();
      }
    }
  });

  test("native coding-agent routes are explicit", () => {
    expect(MODELS["claude-opus-5"]?.routes.claudeAgentSdk?.modelId).toBe(
      "claude-opus-5",
    );
    expect(MODELS["gpt-5.6-sol"]?.routes.codexSdk?.modelId).toBe("gpt-5.6-sol");
  });

  test("resolves native routes back to stable ids", () => {
    expect(modelIdForNativeRoute("openai", "gpt-5.6-sol")).toBe("gpt-5.6-sol");
    expect(modelIdForNativeRoute("openai", "missing-model")).toBeUndefined();
    // The gateway reached both of these through one aliased route, so neither
    // could be attributed. Anthropic addresses them separately, so a dated run
    // and an alias run are now told apart.
    expect(modelIdForNativeRoute("anthropic", "claude-haiku-4-5")).toBe(
      "claude-haiku-4-5",
    );
    expect(
      modelIdForNativeRoute("anthropic", "claude-haiku-4-5-20251001"),
    ).toBe("claude-haiku-4-5-20251001");
    // The model id alone is not the key: another provider serving the same
    // upstream name is a different route.
    expect(modelIdForNativeRoute("google", "gpt-5.6-sol")).toBeUndefined();
  });
});

describe("id guards", () => {
  test("isModelId distinguishes known vs unknown", () => {
    expect(isModelId("gpt-5.5")).toBe(true);
    expect(isModelId("gpt-9000")).toBe(false);
  });

  test("resolves exact native routes without model fallback", () => {
    expect(getNativeRoute("gpt-5.6-sol")).toEqual({
      provider: "openai",
      modelId: "gpt-5.6-sol",
      endpoint: "language",
    });
    expect(requireNativeRoute("text-embedding-3-small", "embedding")).toEqual({
      provider: "openai",
      modelId: "text-embedding-3-small",
      endpoint: "embedding",
    });
    expect(() =>
      requireNativeRoute("text-embedding-3-small", "language"),
    ).toThrow("uses openai embedding, not language");
  });

  test("assertModelId throws on unknown", () => {
    expect(() => {
      assertModelId("gpt-9000");
    }).toThrow("Unknown model id");
    expect(() => {
      assertModelId("claude-opus-4-8");
    }).not.toThrow();
  });
});

describe("pricing accessors", () => {
  test("getModel / getPricing return undefined for unknown", () => {
    expect(getModel("nope")).toBeUndefined();
    expect(getPricing("nope")).toBeUndefined();
  });

  test("OpenAI uncached input bills at the full rate (dpp parity)", () => {
    // gpt-5.4-nano input $0.20/1M → 1M tokens = $0.20.
    expect(
      costForTextUsage("gpt-5.4-nano", {
        inputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(0.2, 6);
  });

  test("OpenAI cached input bills at the cached rate", () => {
    // 1M input, all cached → $0.02 (cachedInput rate), not $0.20.
    expect(
      costForTextUsage("gpt-5.4-nano", {
        inputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(0.02, 6);
  });

  test("current Claude models bill at the published rates", () => {
    const million = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    expect(costForTextUsage("claude-fable-5-2", million)).toBeCloseTo(48, 6);
    expect(costForTextUsage("claude-fable-5-1", million)).toBeCloseTo(60, 6);
    expect(costForTextUsage("claude-opus-5-6", million)).toBeCloseTo(24, 6);
    expect(costForTextUsage("claude-sonnet-5-6", million)).toBeCloseTo(12, 6);
    expect(costForTextUsage("claude-opus-5-5", million)).toBeCloseTo(24, 6);
    expect(costForTextUsage("claude-sonnet-5-5", million)).toBeCloseTo(12, 6);
    expect(
      costForTextUsage("claude-fable-5-2", {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.2, 6);
  });

  test("Claude Haiku 5.5 prompts over 100K tokens bill at five times the rate", () => {
    expect(
      costForTextUsage("claude-haiku-5-5", {
        inputTokens: 100_000,
        outputTokens: 100_000,
      }),
    ).toBeCloseTo(0.06, 6);
    expect(
      costForTextUsage("claude-haiku-5-5", {
        inputTokens: 100_001,
        outputTokens: 100_000,
      }),
    ).toBeCloseTo((100_001 * 0.5 + 100_000 * 2.5) / 1_000_000, 6);
  });

  test("Luna pricing includes cache writes and the published long-context tier", () => {
    expect(getPricing("gpt-5.6-luna")).toEqual({
      modality: "text",
      input: 0.2,
      cachedInput: 0.02,
      cacheWrite: 0.25,
      output: 1.2,
      serviceTierMultipliers: {
        priority: 2,
        fast: 2,
        batch: 0.5,
        flex: 0.5,
        incentivized: 0,
      },
      cacheWriteByTtl: { "30m": 0.25, "12h": 0.5 },
      serverToolPricing: {
        webSearchPerRequest: 0.01,
      },
      longContextSurcharge: {
        thresholdInputTokens: 272_000,
        inputMultiplier: 2,
        outputMultiplier: 1.5,
      },
    });
    expect(
      costForTextUsage("gpt-5.6-luna", {
        inputTokens: 272_000,
        outputTokens: 100_000,
      }),
    ).toBeCloseTo((272_000 * 0.2 + 100_000 * 1.2) / 1_000_000, 9);
    expect(
      costForTextUsage("gpt-5.6-luna", {
        inputTokens: 272_001,
        outputTokens: 100_000,
      }),
    ).toBeCloseTo((272_001 * 0.2 * 2 + 100_000 * 1.2 * 1.5) / 1_000_000, 9);
    expect(
      costForTextUsage("gpt-5.6-luna", {
        inputTokens: 270_000,
        cacheWriteTokens: 2001,
        outputTokens: 0,
      }),
    ).toBeCloseTo(((270_000 * 0.2 + 2001 * 0.25) * 2) / 1_000_000, 9);
  });

  test("Luna cache reads stay on cached-input pricing with cache writes", () => {
    expect(
      costForTextUsage("gpt-5.6-luna", {
        inputTokens: 200_000,
        cachedInputTokens: 100_000,
        cacheWriteTokens: 1000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(
      (100_000 * 0.2 + 100_000 * 0.02 + 1000 * 0.25) / 1_000_000,
      9,
    );
  });

  test("long-context surcharge applies independently to each turn", () => {
    const turns = [
      { inputTokens: 200_000, outputTokens: 100_000 },
      { inputTokens: 200_000, outputTokens: 100_000 },
    ];
    expect(costForTextUsageByTurn("gpt-5.6-luna", turns)).toBeCloseTo(
      (400_000 * 0.2 + 200_000 * 1.2) / 1_000_000,
      9,
    );
  });

  test("Anthropic cache read/write bill separately from input (temporal parity)", () => {
    // Haiku: input $1, output $5, cacheRead $0.1, cacheWrite $1.25 per 1M.
    // 10k input + 100k cacheRead + 5k cacheWrite + 2k output.
    const cost = costForTextUsage("claude-haiku-4-5-20251001", {
      inputTokens: 10_000,
      outputTokens: 2000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 5000,
    });
    const expected =
      (10_000 * 1 + 100_000 * 0.1 + 5000 * 1.25 + 2000 * 5) / 1_000_000;
    expect(cost).toBeCloseTo(expected, 9);
  });

  test("getPerTokenPricing returns fractional rates (monarch parity)", () => {
    expect(getPerTokenPricing("claude-sonnet-4-6")).toEqual({
      input: 3 / 1_000_000,
      output: 15 / 1_000_000,
    });
  });

  test("image models expose output and input prices and are not text-costable (scout parity)", () => {
    const pricing = getPricing("gemini-3-pro-image-preview");
    expect(pricing?.modality).toBe("image");
    if (pricing?.modality === "image") {
      expect(pricing.perImage).toBeCloseTo(0.134, 6);
      expect(pricing.inputPerMillionTokens).toBe(2);
    }
    expect(
      costForTextUsage("gemini-3-pro-image-preview", {
        inputTokens: 1000,
        outputTokens: 1000,
      }),
    ).toBeUndefined();
  });

  test("Gemini image catalog has the published Standard input token rates", () => {
    const expected = [
      ["gemini-3-pro-image-preview", 0.134, 2],
      ["gemini-3.1-flash-image-preview", 0.067, 0.5],
      ["gemini-2.5-flash-image", 0.039, 0.3],
    ] as const;

    for (const [modelId, perImage, inputPerMillionTokens] of expected) {
      expect(getPricing(modelId)).toEqual({
        modality: "image",
        perImage,
        inputPerMillionTokens,
      });
    }
  });
});

describe("native pricing dimensions", () => {
  test("OpenAI cache reads bill at cachedInput, not the full input rate", () => {
    // The AI SDK reports cache reads in the same non-overlapping cacheRead slot
    // for every provider, but OpenAI publishes that rate as `cachedInput` and
    // carries no `cacheRead`. Falling back to `input` would bill nano's cache
    // reads at $0.20/1M instead of $0.02/1M.
    expect(
      costForTextUsage("gpt-5.4-nano", {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.02, 9);
    // Anthropic publishes cacheRead explicitly and it still wins.
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.1, 9);
  });

  test("1h cache writes bill at 2x input, not the 5m rate", () => {
    // Haiku: input $1/1M, so 5m writes $1.25 and 1h writes $2. Pricing only the
    // flat (5m) rate would understate a 1h write by 37.5%.
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokensByTtl: { "1h": 1_000_000 },
      }),
    ).toBeCloseTo(2, 9);
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokensByTtl: { "5m": 1_000_000 },
      }),
    ).toBeCloseTo(1.25, 9);
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokensByTtl: { "5m": 400_000, "1h": 600_000 },
      }),
    ).toBeCloseTo(0.4 * 1.25 + 0.6 * 2, 9);
  });

  test("the TTL split wins over the undifferentiated total, never adds to it", () => {
    // Anthropic reports both cache_creation_input_tokens and the per-TTL
    // breakdown for the SAME tokens. Summing both would bill every write twice.
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokens: 1_000_000,
        cacheWriteTokensByTtl: { "5m": 1_000_000 },
      }),
    ).toBeCloseTo(1.25, 9);
  });

  test("batch tier halves the whole turn", () => {
    const standard = costForTextUsage("claude-haiku-4-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    const batch = costForTextUsage("claude-haiku-4-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      serviceTier: "batch",
    });
    expect(standard).toBeCloseTo(6, 9);
    expect(batch).toBeCloseTo(3, 9);
  });

  test("a tier with no multiplier on file prices nothing rather than guessing", () => {
    // Anthropic publishes no priority rate for Haiku, so the honest answer is
    // "no list price", not a silent 1.0 multiplier.
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 1000,
        outputTokens: 0,
        serviceTier: "priority",
      }),
    ).toBeUndefined();
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 1000,
        outputTokens: 0,
        serviceTier: "standard",
      }),
    ).toBeCloseTo(0.001, 9);
  });

  test("web search bills per request on top of tokens", () => {
    // $10 per 1,000 searches, and it is counted, not measured -- three searches
    // cost $0.03 regardless of token volume.
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 1_000_000,
        outputTokens: 0,
        serverToolRequests: { webSearch: 3 },
      }),
    ).toBeCloseTo(1 + 0.03, 9);
    // The batch multiplier stacks onto the tool charge too.
    expect(
      costForTextUsage("claude-haiku-4-5", {
        inputTokens: 0,
        outputTokens: 0,
        serviceTier: "batch",
        serverToolRequests: { webSearch: 2 },
      }),
    ).toBeCloseTo(0.01, 9);
  });

  test("a billed server tool with no price on file prices nothing", () => {
    // Gemini entries carry no webSearchPerRequest, so a search there is a gap
    // we surface rather than a cost we invent.
    expect(
      costForTextUsage("gemini-4-carbon", {
        inputTokens: 1000,
        outputTokens: 0,
        serverToolRequests: { webSearch: 1 },
      }),
    ).toBeUndefined();
    // OpenAI models with webSearch: true bill $0.01 per web search.
    expect(
      costForTextUsage("gpt-5.4-nano", {
        inputTokens: 1_000_000,
        outputTokens: 0,
        serverToolRequests: { webSearch: 2 },
      }),
    ).toBeCloseTo(0.2 + 0.02, 9);
  });
});

describe("pricingOnly models", () => {
  const PRICING_ONLY = [
    "grok-4.7",
    "muse-wonder-1.0",
    "muse-spark-1.3",
    "muse-spark-1.3-contributor",
  ];

  test("the runtime can never resolve a pricingOnly model", () => {
    for (const id of PRICING_ONLY) {
      expect(isModelId(id)).toBe(true);
      expect(getNativeRoute(id)).toBeUndefined();
      expect(() => requireNativeRoute(id)).toThrow(PricingOnlyModelError);
      expect(() => requireNativeRoute(id, "language")).toThrow(
        PricingOnlyModelError,
      );
      expect(modelIdForNativeRoute("openai", id)).toBeUndefined();
    }
  });

  test("a pricingOnly entry that declares a route is rejected", () => {
    const grok = getModel("grok-4.7");
    expect(
      ModelEntrySchema.safeParse({
        ...grok,
        routes: {
          native: {
            provider: "openai",
            modelId: "grok-4.7",
            endpoint: "language",
          },
        },
      }).success,
    ).toBe(false);
    expect(
      ModelEntrySchema.safeParse({ ...grok, pricingOnly: false }).success,
    ).toBe(false);
  });

  test("Meta Muse models are priced from Meta's published rates", () => {
    for (const id of [
      "muse-wonder-1.0",
      "muse-spark-1.3",
      "muse-spark-1.3-contributor",
    ]) {
      expect(getModel(id)).toMatchObject({
        provider: "meta",
        pricingOnly: true,
        routes: {},
      });
    }
    const million = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    // $4/$20, $1.25/$4.25 and $0.10/$0.20 per 1M (dev.meta.ai).
    expect(costForTextUsage("muse-wonder-1.0", million)).toBeCloseTo(24, 6);
    expect(costForTextUsage("muse-spark-1.3", million)).toBeCloseTo(5.5, 6);
    expect(costForTextUsage("muse-spark-1.3-contributor", million)).toBeCloseTo(
      0.3,
      6,
    );
    // Cached input is a subset of input, billed at the cached rate.
    expect(
      costForTextUsage("muse-wonder-1.0", {
        inputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(0.2, 6);
    expect(
      costForTextUsage("muse-spark-1.3-contributor", {
        inputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(0.002, 6);
  });
});

describe("GPT-6 tier prices", () => {
  // Published standard rates per 1M tokens: input / cached input / output.
  test.each([
    ["gpt-6.1-terra", 1, 0.05, 5],
    ["gpt-6-sol", 2, 0.2, 10],
    ["gpt-6-astra", 10, 1, 50],
    ["gpt-6.2-sol", 2, 0.1, 10],
    ["gpt-6.2-astra", 8, 0.4, 40],
  ])("%s", (id, input, cached, output) => {
    expect(getModel(id)).toMatchObject({
      provider: "openai",
      routes: {
        native: { provider: "openai", modelId: id, endpoint: "language" },
        codexSdk: { modelId: id },
      },
    });
    expect(
      costForTextUsage(id, {
        inputTokens: 100_000,
        outputTokens: 100_000,
        cachedInputTokens: 100_000,
      }),
    ).toBeCloseTo((cached + output) / 10, 9);
    expect(
      costForTextUsage(id, { inputTokens: 100_000, outputTokens: 0 }),
    ).toBeCloseTo(input / 10, 9);
    // Above 272K prompt tokens the whole request bills at 2x input, 1.5x output.
    expect(
      costForTextUsage(id, { inputTokens: 300_000, outputTokens: 100_000 }),
    ).toBeCloseTo(
      (300_000 * input * 2 + 100_000 * output * 1.5) / 1_000_000,
      9,
    );
  });
});

describe("Gemini 4 family", () => {
  test("gemini-4-carbon prices introductory through 2026-11-30 and standard from 2026-12-01", () => {
    expect(getModel("gemini-4-carbon")).toMatchObject({
      provider: "google",
      routes: {
        native: { provider: "google", modelId: "gemini-4-carbon" },
      },
    });
    // 1ms before Dec 1 boundary: introductory $2/$10/$0.10.
    expect(
      costForTextUsage("gemini-4-carbon", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        at: "2026-11-30T23:59:59.999Z",
      }),
    ).toBeCloseTo(12, 6);
    expect(
      costForTextUsage("gemini-4-carbon", {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 1_000_000,
        at: "2026-11-30T23:59:59.999Z",
      }),
    ).toBeCloseTo(0.1, 6);
    // At exact Dec 1 boundary: standard $4/$20/$0.20.
    expect(
      costForTextUsage("gemini-4-carbon", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        at: "2026-12-01T00:00:00Z",
      }),
    ).toBeCloseTo(24, 6);
    expect(
      costForTextUsage("gemini-4-carbon", {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 1_000_000,
        at: "2026-12-01T00:00:00Z",
      }),
    ).toBeCloseTo(0.2, 6);
  });

  test("gemini-4-neon prices at $3/$15, $0.15 cache read per 1M", () => {
    expect(getModel("gemini-4-neon")).toMatchObject({
      provider: "google",
      routes: {
        native: { provider: "google", modelId: "gemini-4-neon" },
      },
    });
    expect(
      costForTextUsage("gemini-4-neon", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
      }),
    ).toBeCloseTo(18.15, 6);
  });

  test("Antigravity effort aliases use canonical rates and discounted cached prompt tokens", () => {
    const at = "2026-12-20T00:00:00Z";
    const usage = {
      at,
      inputTokens: 100,
      cachedInputTokens: 40,
      outputTokens: 40,
    };
    for (const [alias, canonical, usd] of [
      ["gemini-4-hydrogen-medium", "gemini-4-hydrogen", 0.000393],
      ["gemini-4-neon-high", "gemini-4-neon", 0.000786],
      ["gemini-4-carbon-low", "gemini-4-carbon", 0.001048],
    ] as const) {
      expect(getPricing(alias, at)).toEqual(getPricing(canonical, at));
      expect(getNativeRoute(alias)).toBeUndefined();
      expect(costForTextUsage(alias, usage)).toBeCloseTo(usd, 12);
    }
    expect(costForTextUsage("gemini-4-carbon-xhigh", usage)).toBeUndefined();
  });

  test("gemini-4-hydrogen prices at $1.50/$7.50/$0.075 and adds $1.875 cache write on 2027-01-12", () => {
    expect(getModel("gemini-4-hydrogen")).toMatchObject({
      provider: "google",
      routes: {
        native: { provider: "google", modelId: "gemini-4-hydrogen" },
      },
    });
    expect(
      costForTextUsage("gemini-4-hydrogen", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 1_000_000,
        at: "2026-12-07T00:00:00Z",
      }),
    ).toBeCloseTo(1.5 + 7.5 + 0.075 + 1.5, 6);
    expect(
      costForTextUsage("gemini-4-hydrogen", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 1_000_000,
        at: "2027-01-12T00:00:00Z",
      }),
    ).toBeCloseTo(1.5 + 7.5 + 0.075 + 1.875, 6);
  });
});

describe("date-effective pricingPeriods", () => {
  test("gpt-5.6-sol models pre-promo, Aug 21–Nov 30 promo, and Dec 1 standard pricing", () => {
    const usage = {
      inputTokens: 100_000,
      cachedInputTokens: 50_000,
      outputTokens: 100_000,
    };
    // Before promo (2026-08-20): $5/$30/$0.50 cached.
    expect(
      costForTextUsage("gpt-5.6-sol", {
        ...usage,
        at: "2026-08-20T23:59:59Z",
      }),
    ).toBeCloseTo((50_000 * 5 + 50_000 * 0.5 + 100_000 * 30) / 1e6, 9);
    // During promo (2026-08-21 .. 2026-11-30): $4/$20/$0.40 cached.
    expect(
      costForTextUsage("gpt-5.6-sol", {
        ...usage,
        at: "2026-08-21T00:00:00Z",
      }),
    ).toBeCloseTo((50_000 * 4 + 50_000 * 0.4 + 100_000 * 20) / 1e6, 9);
    expect(
      costForTextUsage("gpt-5.6-sol", {
        ...usage,
        at: "2026-11-30T23:59:59Z",
      }),
    ).toBeCloseTo((50_000 * 4 + 50_000 * 0.4 + 100_000 * 20) / 1e6, 9);
    // After promo (2026-12-01): reverts to $5/$30/$0.50 cached.
    expect(
      costForTextUsage("gpt-5.6-sol", {
        ...usage,
        at: "2026-12-01T00:00:00Z",
      }),
    ).toBeCloseTo((50_000 * 5 + 50_000 * 0.5 + 100_000 * 30) / 1e6, 9);
  });

  test("gemini-3.7-flash and gemini-3.8-flash step up on 2027-01-01", () => {
    for (const id of ["gemini-3.7-flash", "gemini-3.8-flash"] as const) {
      expect(getPricing(id, "2026-12-31T23:59:59Z")).toMatchObject({
        input: 0.75,
        output: 3.75,
        cacheRead: 0.075,
      });
      expect(getPricing(id, "2027-01-01T00:00:00Z")).toMatchObject({
        input: 1.5,
        output: 7.5,
        cacheRead: 0.15,
      });
    }
  });

  test("rejects invalid pricing timestamps loudly", () => {
    expect(() => getPricing("gemini-4-carbon", "not-a-date")).toThrow(
      RangeError,
    );
  });

  test("validates pricingPeriods schema invariants", () => {
    const base = getModel("gemini-4-neon");
    if (base === undefined) throw new Error("gemini-4-neon missing");
    // Unbounded period rejected.
    expect(() =>
      ModelEntrySchema.parse({
        ...base,
        pricingPeriods: [{ pricing: base.pricing, reason: "no bounds" }],
      }),
    ).toThrow(/effectiveFrom\/effectiveUntil/);
    // Inverted bounds rejected.
    expect(() =>
      ModelEntrySchema.parse({
        ...base,
        pricingPeriods: [
          {
            effectiveFrom: "2026-12-02T00:00:00Z",
            effectiveUntil: "2026-12-01T00:00:00Z",
            pricing: base.pricing,
            reason: "inverted",
          },
        ],
      }),
    ).toThrow(/earlier/);
    // Overlapping periods rejected.
    expect(() =>
      ModelEntrySchema.parse({
        ...base,
        pricingPeriods: [
          {
            effectiveUntil: "2026-12-10T00:00:00Z",
            pricing: base.pricing,
            reason: "first",
          },
          {
            effectiveFrom: "2026-12-05T00:00:00Z",
            effectiveUntil: "2026-12-15T00:00:00Z",
            pricing: base.pricing,
            reason: "overlap",
          },
        ],
      }),
    ).toThrow(/overlap/);
    // Modality mismatch rejected.
    expect(() =>
      ModelEntrySchema.parse({
        ...base,
        pricingPeriods: [
          {
            effectiveUntil: "2026-12-01T00:00:00Z",
            pricing: {
              modality: "image",
              perImage: 0.1,
              inputPerMillionTokens: 1,
            },
            reason: "wrong modality",
          },
        ],
      }),
    ).toThrow(/modality/);
    // Custom catalog resolution works via costForTextUsageInCatalog and resolvePricing.
    const custom = ModelEntrySchema.parse({
      ...base,
      pricingPeriods: [
        {
          effectiveUntil: "2026-12-01T00:00:00Z",
          pricing: { modality: "text", input: 1, output: 2 },
          reason: "intro",
        },
      ],
    });
    expect(resolvePricing(custom, "2026-11-15T00:00:00Z")).toMatchObject({
      input: 1,
      output: 2,
    });
    expect(
      costForTextUsageInCatalog({ [custom.id]: custom }, custom.id, {
        inputTokens: 1_000_000,
        outputTokens: 0,
        at: "2026-11-15T00:00:00Z",
      }),
    ).toBeCloseTo(1, 6);
  });
});

describe("Grok 4.7", () => {
  test("is a pricing-only xAI model", () => {
    expect(getModel("grok-4.7")).toMatchObject({
      provider: "xai",
      pricingOnly: true,
      routes: {},
    });
    for (const model of modelsByProvider("xai")) {
      expect(model.pricingOnly).toBe(true);
    }
  });

  test("prices short prompts at $2 / $0.50 cached / $6 per 1M", () => {
    // 600 uncached input, 400 cached input (a subset of input), 200 output.
    expect(
      costForTextUsage("grok-4.7", {
        inputTokens: 1000,
        cachedInputTokens: 400,
        outputTokens: 200,
      }),
    ).toBeCloseTo(2600e-6, 12);
  });

  test("bills every token at 2x once the prompt reaches 200k tokens", () => {
    const usage = { cachedInputTokens: 100_000, outputTokens: 1000 };
    expect(
      costForTextUsage("grok-4.7", { ...usage, inputTokens: 199_999 }),
    ).toBeCloseTo((99_999 * 2 + 100_000 * 0.5 + 1000 * 6) / 1e6, 9);
    expect(
      costForTextUsage("grok-4.7", { ...usage, inputTokens: 200_000 }),
    ).toBeCloseTo(((100_000 * 2 + 100_000 * 0.5 + 1000 * 6) * 2) / 1e6, 9);
  });
});

describe("OpenAI Decisions endpoint and pricing", () => {
  test("routes gpt-6-luna to both language and decisions on OpenAI", () => {
    const route = requireNativeRoute("gpt-6-luna", "decisions");
    expect(route).toEqual({
      provider: "openai",
      modelId: "gpt-6-luna",
      endpoints: ["language", "decisions"],
    });
    expect(requireNativeRoute("gpt-6-luna", "language")).toEqual(route);
    expect(nativeRouteEndpoints(route)).toEqual(["language", "decisions"]);
    expect(() => requireNativeRoute("gpt-6-luna", "image")).toThrow(
      "uses openai language/decisions, not image",
    );
  });

  test("rejects decisions endpoint on models that only declare language or embedding", () => {
    expect(() => requireNativeRoute("gpt-6.1-sol", "decisions")).toThrow(
      "uses openai language, not decisions",
    );
    expect(() => requireNativeRoute("claude-sonnet-5", "decisions")).toThrow(
      "uses anthropic language, not decisions",
    );
    expect(() =>
      requireNativeRoute("text-embedding-3-small", "decisions"),
    ).toThrow("uses openai embedding, not decisions");
  });

  test("prices gpt-6-luna decision usage with $0 output tokens unconditionally", () => {
    // $0.10/1M uncached input, $0.01/1M cached input, $0.125/1M cache write.
    expect(
      costForDecisionUsage("gpt-6-luna", { inputTokens: 100_000 }),
    ).toBeCloseTo(0.01, 9);
    expect(
      costForDecisionUsage("gpt-6-luna", {
        inputTokens: 100_000,
        cachedInputTokens: 100_000,
      }),
    ).toBeCloseTo(0.001, 9);
    expect(
      costForDecisionUsage("gpt-6-luna", {
        inputTokens: 100_000,
        cacheWriteTokens: 100_000,
      }),
    ).toBeCloseTo(0.0125, 9);
    // Mixed: 30k uncached + 60k cached + 10k cache write out of 100k input.
    expect(
      costForDecisionUsage("gpt-6-luna", {
        inputTokens: 100_000,
        cachedInputTokens: 60_000,
        cacheWriteTokens: 10_000,
      }),
    ).toBeCloseTo((30_000 * 0.1 + 60_000 * 0.01 + 10_000 * 0.125) / 1e6, 9);
    // Above 272k input tokens the long-context input multiplier applies.
    expect(
      costForDecisionUsage("gpt-6-luna", { inputTokens: 1_000_000 }),
    ).toBeCloseTo(0.2, 9);
    // Clamps uncached to 0 if cached + cacheWrite exceeds reported inputTokens.
    expect(
      costForDecisionUsage("gpt-6-luna", {
        inputTokens: 500,
        cachedInputTokens: 400,
        cacheWriteTokens: 200,
      }),
    ).toBeCloseTo((400 * 0.01 + 200 * 0.125) / 1e6, 12);
    // Unknown or image models return undefined.
    expect(
      costForDecisionUsage("unknown-model", { inputTokens: 1000 }),
    ).toBeUndefined();
    expect(
      costForDecisionUsage("gemini-2.5-flash-image", { inputTokens: 1000 }),
    ).toBeUndefined();
  });
});

describe("Realtime audio pricing", () => {
  test("gpt-realtime-2.1 is priced but never routed through llm-runtime", () => {
    expect(getModel("gpt-realtime-2.1")).toMatchObject({
      provider: "openai",
      pricingOnly: true,
      routes: {},
    });
    expect(() => requireNativeRoute("gpt-realtime-2.1")).toThrow(
      PricingOnlyModelError,
    );
  });

  test("audio tokens bill at the audio rates and text at the remainder", () => {
    // 1,000 input = 800 audio (100 cached) + 200 text (50 cached);
    // 500 output = 400 audio + 100 text. OpenAI per 1M: text $4 / $0.40 / $24,
    // audio $32 / $0.40 / $64.
    expect(
      costForTextUsage("gpt-realtime-2.1", {
        inputTokens: 1000,
        cachedInputTokens: 150,
        audioInputTokens: 800,
        cachedAudioInputTokens: 100,
        outputTokens: 500,
        audioOutputTokens: 400,
      }),
    ).toBeCloseTo((600 + 20 + 22_400 + 40 + 2400 + 25_600) * 1e-6, 12);
  });

  test("an all-cached audio turn needs only the cached audio rate", () => {
    const realtime = getModel("gpt-realtime-2.1");
    if (realtime?.pricing.modality !== "text") {
      throw new Error("gpt-realtime-2.1 must have text pricing");
    }
    const { audioInput: _audioInput, ...pricing } = realtime.pricing;
    const custom = ModelEntrySchema.parse({ ...realtime, pricing });
    expect(
      costForTextUsageInCatalog({ [custom.id]: custom }, custom.id, {
        inputTokens: 100,
        cachedInputTokens: 100,
        audioInputTokens: 100,
        cachedAudioInputTokens: 100,
        outputTokens: 0,
      }),
    ).toBeCloseTo(100 * 0.4e-6, 12);
  });

  test("audio tokens on a model with no audio price are not priced", () => {
    expect(
      costForTextUsage("gpt-6-luna", {
        inputTokens: 100,
        audioInputTokens: 10,
        outputTokens: 10,
      }),
    ).toBeUndefined();
  });

  test("prices gpt-6.3-astra and gemini-3.5-flash-lite at published standard rates", () => {
    // gpt-6.3-astra: $8/1M input, $0.40/1M cachedInput, $40/1M output.
    expect(
      costForTextUsage("gpt-6.3-astra", {
        inputTokens: 1000,
        cachedInputTokens: 500,
        outputTokens: 200,
      }),
    ).toBeCloseTo((500 * 8 + 500 * 0.4 + 200 * 40) * 1e-6, 12);

    // gemini-3.5-flash-lite: pricingOnly, $0.30/1M input, $0.03/1M cacheRead, $2.50/1M output.
    expect(getModel("gemini-3.5-flash-lite")).toMatchObject({
      provider: "google",
      pricingOnly: true,
      routes: {},
    });
    expect(
      costForTextUsage("gemini-3.5-flash-lite", {
        inputTokens: 1000,
        cacheReadTokens: 400,
        outputTokens: 200,
      }),
    ).toBeCloseTo((1000 * 0.3 + 400 * 0.03 + 200 * 2.5) * 1e-6, 12);
  });
});

describe("Wave 1 modalities, Groq, service tiers, TTLs, and apiEquivalentModel", () => {
  test("free modality prices explicitly at $0.00 across helpers and aliases", () => {
    expect(getModel("omni-moderation-latest")).toMatchObject({
      provider: "openai",
      pricingOnly: true,
      pricing: { modality: "free" },
    });
    for (const id of ["omni-moderation-latest", "omni-moderation-2024-09-26"]) {
      expect(
        costForTextUsage(id, { inputTokens: 10_000, outputTokens: 0 }),
      ).toBe(0);
      expect(costForAudioDuration(id, { durationSeconds: 60 })).toBe(0);
      expect(costForAudioGeneration(id, { inputChars: 1000 })).toBe(0);
    }
    expect(
      costForDecisionUsage("omni-moderation-latest", { inputTokens: 500 }),
    ).toBe(0);
  });

  test("audio_duration prices Groq Whisper with 10s minimum and OpenAI Transcribe", () => {
    // Below 10s minimum bills at 10s: (10 / 3600) * 0.111
    expect(
      costForAudioDuration("whisper-large-v3", { durationSeconds: 3 }),
    ).toBeCloseTo((10 / 3600) * 0.111, 12);
    expect(
      costForAudioDuration("whisper-large-v3-turbo", { durationSeconds: 1800 }),
    ).toBeCloseTo(0.02, 12);
    // 0 seconds bills $0 even with a minimum billable duration
    expect(
      costForAudioDuration("whisper-large-v3", { durationSeconds: 0 }),
    ).toBe(0);
    // OpenAI gpt-4o-transcribe: $0.36/hr = $0.006/min; mini: $0.18/hr = $0.003/min
    expect(
      costForAudioDuration("gpt-4o-transcribe", { durationSeconds: 60 }),
    ).toBeCloseTo(0.006, 12);
    expect(
      costForAudioDuration("gpt-4o-mini-transcribe-2025-12-15", {
        durationSeconds: 120,
      }),
    ).toBeCloseTo(0.006, 12);
    // Negative or non-audio models return undefined
    expect(
      costForAudioDuration("whisper-large-v3", { durationSeconds: -1 }),
    ).toBeUndefined();
    expect(
      costForAudioDuration("gpt-6-luna", { durationSeconds: 60 }),
    ).toBeUndefined();
    expect(
      computeAudioDurationCost(MODELS, "gpt-4o-transcribe", {
        durationSeconds: 30,
      }),
    ).toBeCloseTo(0.003, 12);
  });

  test("audio_generation prices token and char TTS models and rejects missing rates", () => {
    expect(
      costForAudioGeneration("gpt-4o-mini-tts", {
        textInputTokens: 1_000_000,
        audioOutputTokens: 500_000,
      }),
    ).toBeCloseTo(0.6 + 6, 9);
    // Input chars on a token-only TTS model fails closed (undefined)
    expect(
      costForAudioGeneration("gpt-4o-mini-tts", { inputChars: 1000 }),
    ).toBeUndefined();
    // Custom char-priced catalog entry works
    const tts = getModel("gpt-4o-mini-tts");
    if (tts === undefined) throw new Error("gpt-4o-mini-tts missing");
    const charTts = ModelEntrySchema.parse({
      ...tts,
      id: "tts-char-test",
      pricing: { modality: "audio_generation", perMillionInputChars: 15 },
    });
    expect(
      computeAudioGenerationCost({ [charTts.id]: charTts }, charTts.id, {
        inputChars: 200_000,
      }),
    ).toBeCloseTo(3, 9);
    // Empty audio_generation pricing object is rejected by schema
    expect(
      ModelEntrySchema.safeParse({
        ...tts,
        pricing: { modality: "audio_generation" },
      }).success,
    ).toBe(false);
  });

  test("flex, incentivized (0x), and 30m/12h cache-write TTLs bill accurately", () => {
    const shortUsage = { inputTokens: 100_000, outputTokens: 100_000 };
    expect(
      costForTextUsage("gpt-6-astra", { ...shortUsage, serviceTier: "flex" }),
    ).toBeCloseTo(((100_000 * 10 + 100_000 * 50) / 1_000_000) * 0.5, 9);
    // OpenAI does not offer Flex or complimentary tokens on GPT-6.3 Astra.
    for (const serviceTier of ["flex", "incentivized"] as const) {
      expect(
        costForTextUsage("gpt-6.3-astra", { ...shortUsage, serviceTier }),
      ).toBeUndefined();
    }
    // Above 272K threshold, flex stacks with longContextSurcharge (2x in, 1.5x out).
    expect(
      costForTextUsage("gpt-6-astra", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        serviceTier: "flex",
      }),
    ).toBeCloseTo((20 + 75) * 0.5, 9);
    expect(
      costForTextUsage("gpt-6-astra", {
        ...shortUsage,
        serviceTier: "incentivized",
      }),
    ).toBe(0);
    // Tool use is excluded from the complimentary offer.
    expect(
      costForTextUsage("gpt-6-astra", {
        ...shortUsage,
        serviceTier: "incentivized",
        serverToolRequests: { webSearch: 2 },
      }),
    ).toBeCloseTo(0.02, 9);
    expect(
      costForTextUsage("gpt-6.3-astra", {
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokensByTtl: { "30m": 100_000, "12h": 100_000 },
      }),
    ).toBeCloseTo(1 + 2, 9);
  });

  test("Groq, xAI, Meta, Anthropic, and Google pricing parity entries resolve cleanly", () => {
    expect(modelsByProvider("groq").length).toBe(5);
    expect(
      costForTextUsage("openai/gpt-oss-120b", {
        inputTokens: 1_000_000,
        cachedInputTokens: 500_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.5 * 0.33 + 0.5 * 0.17 + 0.71, 9);
    // Groq's batch discount does not stack with its cache discount.
    expect(
      costForTextUsage("openai/gpt-oss-120b", {
        inputTokens: 1000,
        outputTokens: 0,
        serviceTier: "batch",
      }),
    ).toBeUndefined();
    expect(
      costForTextUsage("grok-4.7-build", {
        inputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(4, 9);
    expect(
      costForTextUsage("claude-sonnet-4-5-20250929", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(18, 9);
    expect(
      costForTextUsage("gpt-realtime-mini", {
        inputTokens: 1000,
        audioInputTokens: 800,
        cachedInputTokens: 200,
        cachedAudioInputTokens: 200,
        outputTokens: 500,
        audioOutputTokens: 400,
      }),
    ).toBeCloseTo(
      (200 * 0.6 + 600 * 10 + 200 * 0.3 + 100 * 2.4 + 400 * 20) * 1e-6,
      12,
    );
    expect(getModel("muse-wonder-1.0-contributor")?.apiEquivalentModel).toBe(
      "muse-wonder-1.0",
    );
  });

  test("apiEquivalentModel must reference another existing catalog entry", () => {
    const wonder = getModel("muse-wonder-1.0");
    const contrib = getModel("muse-wonder-1.0-contributor");
    if (wonder === undefined || contrib === undefined) {
      throw new Error("Muse Wonder models missing");
    }
    expect(
      CatalogSchema.safeParse({
        [wonder.id]: wonder,
        [contrib.id]: contrib,
      }).success,
    ).toBe(true);
    expect(
      CatalogSchema.safeParse({
        [contrib.id]: contrib,
      }).success,
    ).toBe(false);
    expect(
      CatalogSchema.safeParse({
        [wonder.id]: { ...wonder, apiEquivalentModel: wonder.id },
      }).success,
    ).toBe(false);
  });
});
