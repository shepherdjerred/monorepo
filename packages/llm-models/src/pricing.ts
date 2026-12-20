import type {
  Catalog,
  DecisionUsage,
  ModelEntry,
  ModelPricing,
  ServiceTier,
  TextPricing,
  TextUsage,
} from "./index.ts";

export function getPricingEntry(
  catalog: Catalog,
  id: string,
): ModelEntry | undefined {
  return Object.hasOwn(catalog, id)
    ? catalog[id]
    : Object.values(catalog).find(
        (entry) => entry.pricingAliases?.includes(id) === true,
      );
}

function resolveInstantMs(at: Date | string | undefined): number {
  if (at === undefined) return Date.now();
  const ms = at instanceof Date ? at.getTime() : Date.parse(at);
  if (Number.isNaN(ms)) {
    throw new RangeError(`Invalid pricing timestamp: ${String(at)}`);
  }
  return ms;
}

/**
 * Resolve the pricing in effect for `entry` at instant `at` (defaults to now).
 * Checks bounded `pricingPeriods` (`[effectiveFrom, effectiveUntil)`) before
 * falling back to the model's base `pricing`.
 */
export function resolvePricingForEntry(
  entry: ModelEntry,
  at?: Date | string,
): ModelPricing {
  const periods = entry.pricingPeriods;
  if (periods === undefined || periods.length === 0) {
    return entry.pricing;
  }
  const ms = resolveInstantMs(at);
  for (const period of periods) {
    const start =
      period.effectiveFrom === undefined
        ? Number.NEGATIVE_INFINITY
        : Date.parse(period.effectiveFrom);
    const end =
      period.effectiveUntil === undefined
        ? Number.POSITIVE_INFINITY
        : Date.parse(period.effectiveUntil);
    if (ms >= start && ms < end) {
      return period.pricing;
    }
  }
  return entry.pricing;
}

/**
 * Price per 1M for reading a cached prompt prefix.
 *
 * The two providers name this field differently and only one of them uses
 * `cacheRead`: Anthropic publishes an explicit cache-read rate, while OpenAI
 * calls the same thing `cachedInput`. Falling straight back to `input` would
 * bill an OpenAI cache read at the full uncached rate — a 10x overcharge on
 * gpt-5.4-nano — so `cachedInput` sits between them in the chain.
 */
function cacheReadPrice(pricing: TextPricing): number {
  return pricing.cacheRead ?? pricing.cachedInput ?? pricing.input;
}

/**
 * Cache-write tokens and their unscaled cost (still per 1M, like the other
 * token terms). The per-TTL breakdown wins where present, because it describes
 * the same tokens as the flat total at a more accurate price.
 */
function cacheWriteCost(
  pricing: TextPricing,
  usage: TextUsage,
): { billedTokens: number; cost: number } {
  const flat = pricing.cacheWrite ?? pricing.input;
  const byTtl = usage.cacheWriteTokensByTtl;
  if (byTtl === undefined) {
    const billedTokens = usage.cacheWriteTokens ?? 0;
    return { billedTokens, cost: billedTokens * flat };
  }
  const fiveMinute = byTtl["5m"] ?? 0;
  const hour = byTtl["1h"] ?? 0;
  return {
    billedTokens: fiveMinute + hour,
    cost:
      fiveMinute * (pricing.cacheWriteByTtl?.["5m"] ?? flat) +
      hour * (pricing.cacheWriteByTtl?.["1h"] ?? flat),
  };
}

/**
 * The whole-turn multiplier for a reported service tier, or `undefined` when
 * the model has no price on file for that tier.
 */
function serviceTierMultiplier(
  pricing: TextPricing,
  tier: ServiceTier | undefined,
): number | undefined {
  return tier === undefined || tier === "standard"
    ? 1
    : pricing.serviceTierMultipliers?.[tier];
}

/**
 * USD for per-request server tools, or `undefined` when a tool was billed and
 * no per-request price is on file.
 */
function serverToolCost(
  pricing: TextPricing,
  requests: TextUsage["serverToolRequests"],
): number | undefined {
  const webSearch = requests?.webSearch ?? 0;
  if (webSearch === 0) return 0;
  const perRequest = pricing.serverToolPricing?.webSearchPerRequest;
  return perRequest === undefined ? undefined : webSearch * perRequest;
}

/**
 * Unscaled (per-1M) audio cost, or `undefined` when the turn reports audio
 * tokens the model has no audio price for — such a turn is left unpriced
 * rather than billed at a text rate.
 */
function audioCost(
  pricing: TextPricing,
  usage: TextUsage,
): { input: number; output: number } | undefined {
  const audioInput = usage.audioInputTokens ?? 0;
  const cachedAudio = Math.min(usage.cachedAudioInputTokens ?? 0, audioInput);
  const audioOutput = usage.audioOutputTokens ?? 0;
  const uncachedAudio = audioInput - cachedAudio;
  // Each rate is required only when the turn has tokens billed at it.
  if (uncachedAudio > 0 && pricing.audioInput === undefined) return undefined;
  if (cachedAudio > 0 && pricing.cachedAudioInput === undefined) {
    return undefined;
  }
  const input =
    uncachedAudio * (pricing.audioInput ?? 0) +
    cachedAudio * (pricing.cachedAudioInput ?? 0);
  let output = 0;
  if (audioOutput > 0) {
    if (pricing.audioOutput === undefined) return undefined;
    output = audioOutput * pricing.audioOutput;
  }
  return { input, output };
}

/**
 * Total USD for a text-model turn against an explicit `Catalog`. Useful for
 * callers (e.g. tests or repricing harnesses) passing a custom catalog without
 * duplicating the billing formula.
 */
export function computeTextUsageCost(
  catalog: Catalog,
  id: string,
  usage: TextUsage,
): number | undefined {
  const entry = getPricingEntry(catalog, id);
  if (entry === undefined) {
    return undefined;
  }
  const pricing = resolvePricingForEntry(entry, usage.at);
  if (pricing.modality !== "text") {
    return undefined;
  }

  const tierMultiplier = serviceTierMultiplier(pricing, usage.serviceTier);
  if (tierMultiplier === undefined) {
    return undefined;
  }

  const toolCost = serverToolCost(pricing, usage.serverToolRequests);
  if (toolCost === undefined) {
    return undefined;
  }

  const audio = audioCost(pricing, usage);
  if (audio === undefined) {
    return undefined;
  }

  // Audio tokens are subsets of the input/output totals with their own
  // prices; the text prices apply to the remainder.
  const textInput = Math.max(
    0,
    usage.inputTokens - (usage.audioInputTokens ?? 0),
  );
  const cachedInput = Math.max(
    0,
    (usage.cachedInputTokens ?? 0) - (usage.cachedAudioInputTokens ?? 0),
  );
  const textOutput = Math.max(
    0,
    usage.outputTokens - (usage.audioOutputTokens ?? 0),
  );
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = cacheWriteCost(pricing, usage);
  const uncachedInput = Math.max(0, textInput - cachedInput);
  const billedInputTokens =
    usage.inputTokens + cacheRead + cacheWrite.billedTokens;
  const longContext = pricing.longContextSurcharge;
  const surchargeApplies =
    longContext !== undefined &&
    billedInputTokens > longContext.thresholdInputTokens;
  const inputMultiplier = surchargeApplies ? longContext.inputMultiplier : 1;
  const outputMultiplier = surchargeApplies ? longContext.outputMultiplier : 1;
  const cachedInputPrice =
    pricing.cachedInput ??
    (entry.provider === "google" ? pricing.cacheRead : undefined) ??
    pricing.input;

  const tokenCost =
    (uncachedInput * pricing.input +
      cachedInput * cachedInputPrice +
      cacheRead * cacheReadPrice(pricing) +
      cacheWrite.cost +
      audio.input) *
      inputMultiplier +
    (textOutput * pricing.output + audio.output) * outputMultiplier;

  return (tokenCost / 1_000_000 + toolCost) * tierMultiplier;
}

/** Total USD for an OpenAI `/v1/decisions` request against an explicit `Catalog`. */
export function computeDecisionUsageCost(
  catalog: Catalog,
  modelId: string,
  usage: DecisionUsage,
): number | undefined {
  const entry = catalog[modelId];
  if (entry === undefined) {
    return undefined;
  }
  const pricing = resolvePricingForEntry(entry, usage.at);
  if (pricing.modality !== "text") {
    return undefined;
  }
  const cachedInput = usage.cachedInputTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const uncached = Math.max(0, usage.inputTokens - cachedInput - cacheWrite);
  const longContext = pricing.longContextSurcharge;
  const surchargeApplies =
    longContext !== undefined &&
    usage.inputTokens > longContext.thresholdInputTokens;
  const inputMultiplier = surchargeApplies ? longContext.inputMultiplier : 1;

  const tokenCost =
    (uncached * pricing.input +
      cachedInput * (pricing.cachedInput ?? pricing.input) +
      cacheWrite * (pricing.cacheWrite ?? pricing.input)) *
    inputMultiplier;

  return tokenCost / 1_000_000;
}
