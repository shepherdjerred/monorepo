import {
  ReasoningEffortTierSchema,
  type ReasoningEffortTier,
  type SessionReasoningEffort,
} from "@shepherdjerred/iris-protocol/sessions";
import { getModel, requireNativeRoute } from "@shepherdjerred/llm-models";
import {
  createLlmRuntime,
  mergeProviderOptions,
  type LlmRuntime,
  type ProviderOptions,
} from "@shepherdjerred/llm-runtime";
import type { WebSearchUserLocation } from "@shepherdjerred/llm-runtime/web-search";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

const ALL_EFFORT_TIERS: readonly ReasoningEffortTier[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const GOOGLE_STANDARD_TIERS: readonly ReasoningEffortTier[] = [
  "low",
  "medium",
  "high",
];

const GOOGLE_XHIGH_TIERS: readonly ReasoningEffortTier[] = [
  "low",
  "medium",
  "high",
  "xhigh",
];

function isGoogleXhighModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return lower.includes("neon") || lower.includes("hydrogen");
}

function isGoogleMixedToolSearchModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return lower.startsWith("gemini-4") || lower.startsWith("gemini-3.8");
}

export function getModelEffortTiers(
  modelId: string,
): readonly ReasoningEffortTier[] {
  const entry = getModel(modelId);
  if (entry === undefined) return GOOGLE_STANDARD_TIERS;

  if (entry.provider === "anthropic") {
    const filtered: ReasoningEffortTier[] = [];
    for (const tier of entry.capabilities.effortTiers ?? []) {
      const parsed = ReasoningEffortTierSchema.safeParse(tier);
      if (parsed.success) filtered.push(parsed.data);
    }
    if (filtered.length > 0) return filtered;
    return GOOGLE_STANDARD_TIERS;
  }

  if (entry.provider === "openai") {
    return ALL_EFFORT_TIERS;
  }

  if (entry.provider === "google") {
    return isGoogleXhighModel(modelId)
      ? GOOGLE_XHIGH_TIERS
      : GOOGLE_STANDARD_TIERS;
  }

  return GOOGLE_STANDARD_TIERS;
}

export function modelSupportsWebSearch(modelId: string): boolean {
  const entry = getModel(modelId);
  if (entry === undefined) return false;
  if (entry.capabilities.webSearch) return true;
  if (entry.provider === "google" && isGoogleMixedToolSearchModel(modelId)) {
    return true;
  }
  return false;
}

function resolveGoogleThinkingLevel(
  modelId: string,
  effort: SessionReasoningEffort,
): "low" | "medium" | "high" | "xhigh" | undefined {
  if (effort === "auto") return undefined;
  const allowXhigh = isGoogleXhighModel(modelId);
  if (effort === "max" || effort === "xhigh") {
    return allowXhigh ? "xhigh" : "high";
  }
  return effort;
}

function buildAnthropicOptions(
  modelId: string,
  effort: SessionReasoningEffort,
  sessionKind: "home" | "topic",
): {
  readonly providerOptions: ProviderOptions;
  readonly effectiveEffort: string | undefined;
} {
  const entry = getModel(modelId);
  const anthropic: ProviderOptions[string] = {
    cacheControl:
      sessionKind === "home"
        ? { type: "ephemeral", ttl: "1h" }
        : { type: "ephemeral" },
    sendReasoning: true,
  };
  let effectiveEffort: string | undefined;

  if (entry?.capabilities.adaptiveThinking === true) {
    anthropic["thinking"] = { type: "adaptive", display: "summarized" };
    if (
      effort !== "auto" &&
      entry.capabilities.effortTiers?.includes(effort) === true
    ) {
      anthropic["effort"] = effort;
      effectiveEffort = effort;
    }
  } else if (entry?.capabilities.reasoning === true) {
    const budgetTokens =
      effort === "low"
        ? 2048
        : effort === "high" || effort === "xhigh" || effort === "max"
          ? 10_240
          : 4096;
    anthropic["thinking"] = { type: "enabled", budgetTokens };
    effectiveEffort = effort === "auto" ? "medium" : effort;
  }

  return {
    providerOptions: { anthropic },
    effectiveEffort,
  };
}

function buildOpenAiOptions(
  modelId: string,
  effort: SessionReasoningEffort,
): {
  readonly providerOptions: ProviderOptions;
  readonly effectiveEffort: string | undefined;
} {
  const entry = getModel(modelId);
  const openai: ProviderOptions[string] = {
    promptCacheRetention: "24h",
  };
  let effectiveEffort: string | undefined;

  if (entry?.capabilities.reasoning === true) {
    openai["reasoningSummary"] = "detailed";
    openai["include"] = ["reasoning.encrypted_content"];
    if (effort !== "auto") {
      openai["reasoningEffort"] = effort;
      effectiveEffort = effort;
    }
  }

  return {
    providerOptions: { openai },
    effectiveEffort,
  };
}

function buildGoogleOptions(
  modelId: string,
  effort: SessionReasoningEffort,
): {
  readonly providerOptions: ProviderOptions;
  readonly effectiveEffort: string | undefined;
} {
  const entry = getModel(modelId);
  if (entry?.capabilities.reasoning !== true) {
    return { providerOptions: {}, effectiveEffort: undefined };
  }
  const thinkingLevel = resolveGoogleThinkingLevel(modelId, effort);
  return {
    providerOptions: {
      google: {
        thinkingConfig: {
          includeThoughts: true,
          ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        },
      },
    },
    effectiveEffort: thinkingLevel,
  };
}

const OPENAI_WEB_SEARCH_LOCATION: WebSearchUserLocation = {
  type: "approximate",
  country: "US",
  timezone: "America/Los_Angeles",
};

export type TurnProviderConfig = {
  readonly provider: "openai" | "anthropic" | "google";
  readonly providerOptions: ProviderOptions;
  readonly promptCacheKey: string | undefined;
  readonly useWebSearch: boolean;
  readonly useWebFetch: boolean;
  readonly useUrlContext: boolean;
  readonly webSearchLocation: WebSearchUserLocation | undefined;
  readonly effectiveEffort: string | undefined;
};

export function createIrisLlmRuntime(config: IrisDaemonConfig): LlmRuntime {
  if (config.llmGatewayApiKey === "") {
    throw new Error(
      "LLM_GATEWAY_API_KEY is not configured in ~/.iris/secrets/env",
    );
  }
  return createLlmRuntime({
    appName: "iris",
    service: "iris",
    credentials: {
      gateway: {
        url: config.llmGatewayUrl,
        apiKey: config.llmGatewayApiKey,
        caller: "iris",
        host: config.hostName,
      },
    },
  });
}

export function buildTurnProviderConfig(input: {
  readonly modelId: string;
  readonly sessionId: string;
  readonly sessionKind?: "home" | "topic" | undefined;
  readonly reasoningEffort: SessionReasoningEffort;
  readonly webSearchEnabled: boolean;
}): TurnProviderConfig {
  const sessionKind = input.sessionKind ?? "topic";
  const { provider } = requireNativeRoute(input.modelId, "language");
  const built =
    provider === "anthropic"
      ? buildAnthropicOptions(input.modelId, input.reasoningEffort, sessionKind)
      : provider === "openai"
        ? buildOpenAiOptions(input.modelId, input.reasoningEffort)
        : buildGoogleOptions(input.modelId, input.reasoningEffort);

  const useWebSearch =
    input.webSearchEnabled && modelSupportsWebSearch(input.modelId);

  return {
    provider,
    providerOptions: built.providerOptions,
    promptCacheKey:
      provider === "openai" ? `iris:${input.sessionId}` : undefined,
    useWebSearch,
    useWebFetch: useWebSearch && provider === "anthropic",
    useUrlContext:
      useWebSearch &&
      provider === "google" &&
      isGoogleMixedToolSearchModel(input.modelId),
    webSearchLocation:
      provider === "openai" ? OPENAI_WEB_SEARCH_LOCATION : undefined,
    effectiveEffort: built.effectiveEffort,
  };
}

/** Gateway settings plus the provider's own, ready to spread into an AI SDK call. */
export function buildTurnCallOptions(input: {
  readonly llm: LlmRuntime;
  readonly workload: string;
  readonly modelId: string;
  readonly providerConfig: TurnProviderConfig;
}): Omit<ReturnType<LlmRuntime["callOptions"]>, "providerOptions"> & {
  readonly providerOptions?: ProviderOptions;
} {
  const { promptCacheKey, providerOptions } = input.providerConfig;
  const base = input.llm.callOptions({
    workload: input.workload,
    model: input.modelId,
    ...(promptCacheKey === undefined ? {} : { promptCacheKey }),
  });
  const merged = mergeProviderOptions(base.providerOptions, providerOptions);
  return {
    ...base,
    ...(merged === undefined ? {} : { providerOptions: merged }),
  };
}
