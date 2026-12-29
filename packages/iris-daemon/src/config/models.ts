import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import {
  getModel,
  resolvePricing,
  type ModelEntry,
} from "@shepherdjerred/llm-models";
import {
  getModelEffortTiers,
  modelSupportsWebSearch,
} from "#src/brain/provider-options.ts";

const CURATED_MODELS: readonly {
  readonly id: string;
  readonly tier: "fast" | "deep";
}[] = [
  // Anthropic (latest generation)
  { id: "claude-fable-5-2", tier: "deep" },
  { id: "claude-opus-5-6", tier: "deep" },
  { id: "claude-sonnet-5-6", tier: "deep" },
  { id: "claude-haiku-5-5", tier: "fast" },
  // OpenAI (latest generation enabled on gateway project)
  { id: "gpt-6.2-astra", tier: "deep" },
  { id: "gpt-6.2-sol", tier: "deep" },
  { id: "gpt-6.1-terra", tier: "fast" },
  { id: "gpt-6-luna", tier: "fast" },
  // Google (latest generation)
  { id: "gemini-4-carbon", tier: "deep" },
  { id: "gemini-4-neon", tier: "deep" },
  { id: "gemini-4-hydrogen", tier: "fast" },
];

function toModelOption(
  entry: ModelEntry,
  tier: "fast" | "deep",
): ModelOption | null {
  if (entry.pricing.modality !== "text") return null;
  if (
    entry.provider !== "openai" &&
    entry.provider !== "anthropic" &&
    entry.provider !== "google"
  ) {
    return null;
  }
  const effortTiers = getModelEffortTiers(entry.id);
  const pricing = resolvePricing(entry);
  const surcharge =
    pricing.modality === "text" ? pricing.longContextSurcharge : undefined;
  return {
    id: entry.id,
    provider: entry.provider,
    displayName: entry.displayName,
    description: entry.description ?? "",
    tier,
    contextWindow: entry.contextWindow ?? 200_000,
    ...(surcharge === undefined
      ? {}
      : {
          xlThresholdTokens: surcharge.thresholdInputTokens,
          xlInputMultiplier: surcharge.inputMultiplier,
          xlOutputMultiplier: surcharge.outputMultiplier,
        }),
    inputUsdPerMillion: entry.pricing.input,
    outputUsdPerMillion: entry.pricing.output,
    ...(effortTiers.length > 0 ? { effortTiers: [...effortTiers] } : {}),
    supportsWebSearch: modelSupportsWebSearch(entry.id),
    supportsReasoningSummaries: entry.capabilities.reasoning,
  };
}

export function listIrisModelCatalog(): readonly ModelOption[] {
  const options: ModelOption[] = [];
  for (const curated of CURATED_MODELS) {
    const entry = getModel(curated.id);
    if (entry === undefined) continue;
    const option = toModelOption(entry, curated.tier);
    if (option !== null) options.push(option);
  }
  return options;
}
