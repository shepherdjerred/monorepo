import type { CatalogModel } from "#modules/llm/reports/schema.ts";

type PricedModel = CatalogModel & {
  readonly pricing: {
    readonly modality: "text";
    readonly input: number;
    readonly cachedInput: number;
    readonly cacheWrite?: number;
    readonly output: number;
  };
};

function model(
  identity: readonly [provider: string, id: string, displayName: string],
  prices: readonly [
    input: number,
    cachedInput: number,
    output: number,
    cacheWrite?: number,
  ],
  extra: Partial<CatalogModel> = {},
): PricedModel {
  const [provider, id, displayName] = identity;
  const [input, cachedInput, output, cacheWrite] = prices;
  return {
    id,
    provider,
    displayName,
    status: "current",
    ...extra,
    pricing: {
      modality: "text",
      input,
      cachedInput,
      ...(cacheWrite === undefined ? {} : { cacheWrite }),
      output,
    },
  };
}

/** Prices are USD per million tokens and are invented for the fixture. */
export const FIXTURE_CATALOG: readonly PricedModel[] = [
  model(
    ["anthropic", "claude-opus-4-5", "Claude Opus 4.5"],
    [5, 0.5, 25, 6.25],
    {
      pricingAliases: ["claude-opus-4-5-latest"],
    },
  ),
  model(
    ["anthropic", "claude-sonnet-4-5", "Claude Sonnet 4.5"],
    [3, 0.3, 15, 3.75],
  ),
  model(
    ["anthropic", "claude-haiku-4-5", "Claude Haiku 4.5"],
    [1, 0.1, 5, 1.25],
  ),
  model(["openai", "gpt-5.4", "GPT-5.4"], [2.5, 0.25, 12]),
  model(["openai", "gpt-5.4-mini", "GPT-5.4 mini"], [0.4, 0.04, 1.6]),
  model(["openai", "gpt-5.4-codex", "GPT-5.4 Codex"], [2.5, 0.25, 12], {
    apiEquivalentModel: "gpt-5.4",
  }),
  model(["google", "gemini-2.5-pro", "Gemini 2.5 Pro"], [1.25, 0.125, 10]),
  model(["xai", "grok-3-mini", "Grok 3 mini"], [0.3, 0.075, 0.5]),
  model(
    ["groq", "llama-3.3-70b-versatile", "Llama 3.3 70B"],
    [0.59, 0.59, 0.79],
  ),
  model(["openai", "o1-preview", "o1-preview"], [15, 7.5, 60], {
    status: "deprecated",
    pricingOnly: true,
  }),
];

type FixtureUsage = {
  readonly input: number;
  readonly cached: number;
  readonly cacheWrite: number;
  readonly output: number;
};

/** Null when the catalog has no entry for the model, as in the gateway. */
export function fixtureCostUsd(
  modelId: string,
  usage: FixtureUsage,
): number | null {
  const entry = FIXTURE_CATALOG.find((candidate) => candidate.id === modelId);
  if (entry === undefined) return null;
  const { pricing } = entry;
  return (
    (usage.input * pricing.input +
      usage.cached * pricing.cachedInput +
      usage.cacheWrite * (pricing.cacheWrite ?? pricing.input) +
      usage.output * pricing.output) /
    1_000_000
  );
}

/** The catalog as the gateway sends it: what an entry lacks is null. */
export function catalogOnTheWire(): unknown[] {
  return FIXTURE_CATALOG.map((entry) => ({
    pricingOnly: null,
    apiEquivalentModel: null,
    pricingAliases: null,
    pricingPeriods: null,
    ...entry,
    pricing: {
      cacheRead: null,
      cacheWrite: null,
      cacheWriteByTtl: null,
      longContextSurcharge: null,
      ...entry.pricing,
    },
  }));
}
