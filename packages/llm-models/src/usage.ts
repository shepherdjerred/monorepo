/** What a call consumed, as the cost functions take it. */
import type { CacheTtl, ServiceTier } from "./pricing-schema.ts";

export type TextUsage = {
  inputTokens: number;
  outputTokens: number;
  /** OpenAI: cached-input tokens (a subset of `inputTokens`, billed at the cached rate). */
  cachedInputTokens?: number;
  /** Anthropic: cache-read tokens (separate from `inputTokens`). */
  cacheReadTokens?: number;
  /** Anthropic: cache-creation tokens (separate from `inputTokens`). */
  cacheWriteTokens?: number;
  /** Anthropic `usage.cache_creation`, split by TTL bucket (authoritative over `cacheWriteTokens`). */
  cacheWriteTokensByTtl?: Partial<Record<CacheTtl, number>>;
  /** Audio input tokens (a subset of `inputTokens`), billed at `audioInput`. */
  audioInputTokens?: number;
  /** Cached audio input tokens (a subset of `audioInputTokens` and `cachedInputTokens`). */
  cachedAudioInputTokens?: number;
  /** Audio output tokens (a subset of `outputTokens`), billed at `audioOutput`. */
  audioOutputTokens?: number;
  /** The tier the provider reports the turn ran under. Absent means `standard`. */
  serviceTier?: ServiceTier;
  /** Server-side tool invocations, billed per request rather than per token. */
  serverToolRequests?: { webSearch?: number };
  /** When the turn happened, for date-effective `pricingPeriods`. Defaults to now. */
  at?: Date | string;
};

export type DecisionUsage = {
  inputTokens: number;
  cachedInputTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  /** When the request happened, for date-effective `pricingPeriods`. Defaults to now. */
  at?: Date | string | undefined;
};

export type AudioDurationUsage = {
  durationSeconds: number;
  at?: Date | string | undefined;
};

export type AudioGenerationUsage = {
  inputChars?: number | undefined;
  textInputTokens?: number | undefined;
  audioOutputTokens?: number | undefined;
  at?: Date | string | undefined;
};
