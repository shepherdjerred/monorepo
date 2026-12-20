/**
 * `@shepherdjerred/llm-models` — language-neutral catalog of the active LLM
 * models we use, with pricing and capabilities.
 *
 * The source of truth is `catalog.json` (read by every language). This module
 * is the TypeScript view: it validates the JSON with Zod at load and exposes
 * typed accessors. Python consumers validate the same JSON with Pydantic.
 *
 * Units: text and image-input token prices are **USD per 1,000,000 tokens**;
 * image-output prices are **USD per image**.
 */
import { z } from "zod";
import catalogJson from "./catalog.json" with { type: "json" };
import {
  computeDecisionUsageCost,
  computeTextUsageCost,
  getPricingEntry,
  resolvePricingForEntry,
} from "./pricing.ts";

/**
 * A transport `llm-runtime` can call: the providers with a native route and
 * an SDK client. Every exhaustive switch over `Provider` is a runtime path.
 */
export const ProviderSchema = z.enum(["openai", "anthropic", "google"]);
export type Provider = z.infer<typeof ProviderSchema>;

/**
 * Who made and bills a model, for cost attribution. A superset of `Provider`:
 * a creator we only price (Moonshot's Kimi, xAI's Grok or Meta's Muse, logged by a local coding agent)
 * has no transport, so its entries are `pricingOnly` and never routable.
 */
export const ModelCreatorSchema = z.enum([
  "openai",
  "anthropic",
  "google",
  "moonshot",
  "xai",
  "meta",
]);
export type ModelCreator = z.infer<typeof ModelCreatorSchema>;

export const LongContextSurchargeSchema = z.strictObject({
  /** The surcharge applies only when the complete request exceeds this input-token count. */
  thresholdInputTokens: z.number().int().nonnegative(),
  inputMultiplier: z.number().positive(),
  outputMultiplier: z.number().positive(),
});
export type LongContextSurcharge = z.infer<typeof LongContextSurchargeSchema>;

/**
 * How long a cache entry lives. Providers charge a different write price per
 * TTL, so the bucket is a pricing dimension, not a detail.
 */
export const CacheTtlSchema = z.enum(["5m", "1h"]);
export type CacheTtl = z.infer<typeof CacheTtlSchema>;

/**
 * The billing tier a request ran under, as the provider reports it back.
 * `batch` is roughly half price; `priority` is a premium.
 */
export const ServiceTierSchema = z.enum(["standard", "priority", "batch"]);
export type ServiceTier = z.infer<typeof ServiceTierSchema>;

/** USD per 1M tokens. Cache fields describe provider-specific discounted reads and billed writes. */
export const TextPricingSchema = z.strictObject({
  modality: z.literal("text"),
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cachedInput: z.number().nonnegative().optional(),
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional(),
  /**
   * Audio token prices, for models that bill audio separately from text
   * (OpenAI Realtime). Audio tokens are a subset of the turn's input/output
   * totals; the text prices apply to the remainder. A turn that reports audio
   * tokens against a model with no audio price is not priced.
   */
  audioInput: z.number().nonnegative().optional(),
  cachedAudioInput: z.number().nonnegative().optional(),
  audioOutput: z.number().nonnegative().optional(),
  /**
   * Per-TTL cache-write prices, where the provider charges by bucket. Takes
   * precedence over the flat `cacheWrite` for tokens whose TTL is known;
   * `cacheWrite` remains the fallback for a provider that reports an
   * undifferentiated total.
   */
  cacheWriteByTtl: z
    .strictObject({
      "5m": z.number().nonnegative().optional(),
      "1h": z.number().nonnegative().optional(),
    })
    .optional(),
  /**
   * Multipliers applied to the whole turn when the response reports a
   * non-standard `service_tier`. Absent means the model is not offered on that
   * tier, and a request claiming it is a contract violation worth failing on
   * rather than silently pricing at 1.0.
   */
  serviceTierMultipliers: z
    .strictObject({
      priority: z.number().positive().optional(),
      batch: z.number().positive().optional(),
    })
    .optional(),
  /**
   * Server-side tools the provider bills per request rather than per token.
   * USD per request, NOT per 1M — these are counted, not measured.
   */
  serverToolPricing: z
    .strictObject({
      webSearchPerRequest: z.number().nonnegative().optional(),
    })
    .optional(),
  longContextSurcharge: LongContextSurchargeSchema.optional(),
});
export type TextPricing = z.infer<typeof TextPricingSchema>;

/** Image output is USD per image; image input is USD per 1M tokens. */
export const ImagePricingSchema = z.strictObject({
  modality: z.literal("image"),
  perImage: z.number().nonnegative(),
  inputPerMillionTokens: z.number().nonnegative(),
});
export type ImagePricing = z.infer<typeof ImagePricingSchema>;

export const ModelPricingSchema = z.discriminatedUnion("modality", [
  TextPricingSchema,
  ImagePricingSchema,
]);
export type ModelPricing = z.infer<typeof ModelPricingSchema>;

/**
 * One time-bounded pricing override in effect for the half-open interval
 * `[effectiveFrom, effectiveUntil)`. Used for introductory/promotional rates
 * and scheduled price transitions so historical attribution stays exact while
 * live calls automatically switch at the boundary.
 */
export const PricingPeriodSchema = z
  .strictObject({
    effectiveFrom: z.iso.datetime({ offset: true }).optional(),
    effectiveUntil: z.iso.datetime({ offset: true }).optional(),
    pricing: ModelPricingSchema,
    reason: z.string().min(1),
  })
  .refine(
    (period) =>
      period.effectiveFrom !== undefined || period.effectiveUntil !== undefined,
    {
      error:
        "pricingPeriod requires at least one of effectiveFrom/effectiveUntil",
    },
  )
  .refine(
    (period) =>
      period.effectiveFrom === undefined ||
      period.effectiveUntil === undefined ||
      Date.parse(period.effectiveFrom) < Date.parse(period.effectiveUntil),
    {
      error: "pricingPeriod effectiveFrom must be earlier than effectiveUntil",
    },
  );
export type PricingPeriod = z.infer<typeof PricingPeriodSchema>;

export const ModelCapabilitiesSchema = z.strictObject({
  inputModalities: z.array(z.enum(["text", "image", "audio", "video"])),
  outputModalities: z.array(z.enum(["text", "image", "audio", "embedding"])),
  tools: z.boolean(),
  structuredOutputs: z.boolean(),
  webSearch: z.boolean(),
  reasoning: z.boolean(),
  supportsTemperature: z.boolean(),
  supportsTopP: z.boolean(),
  maxTokens: z.number().int().positive().optional(),
  adaptiveThinking: z.boolean().optional(),
  effortTiers: z.array(z.string()).optional(),
});
export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;

export const ModelEndpointSchema = z.enum([
  "language",
  "embedding",
  "image",
  "decisions",
]);
export type ModelEndpoint = z.infer<typeof ModelEndpointSchema>;

const SingleEndpointNativeRouteSchema = z.strictObject({
  provider: ProviderSchema,
  modelId: z.string().min(1),
  endpoint: ModelEndpointSchema,
});

const MultiEndpointNativeRouteSchema = z.strictObject({
  provider: ProviderSchema,
  modelId: z.string().min(1),
  endpoints: z
    .array(ModelEndpointSchema)
    .min(1)
    .refine((items) => new Set(items).size === items.length, {
      error: "NativeRoute endpoints must be unique",
    }),
});

/**
 * How to reach this model on its first-party provider.
 *
 * `provider` is the transport, which is not always the creator: Claude served
 * through Vertex would carry `provider: "google"` with `ModelEntry.provider`
 * still `"anthropic"`. Keeping them separate is what lets cost attribution and
 * credential selection disagree when they legitimately should.
 */
export const NativeRouteSchema = z.union([
  SingleEndpointNativeRouteSchema,
  MultiEndpointNativeRouteSchema,
]);
export type NativeRoute = z.infer<typeof NativeRouteSchema>;

export function nativeRouteEndpoints(
  route: NativeRoute,
): readonly ModelEndpoint[] {
  return "endpoints" in route ? route.endpoints : [route.endpoint];
}

export const NativeSdkRouteSchema = z.strictObject({
  modelId: z.string().min(1),
});
export type NativeSdkRoute = z.infer<typeof NativeSdkRouteSchema>;

export const ModelRoutesSchema = z.strictObject({
  /**
   * Optional on purpose: a model whose provider has retired it keeps its
   * catalog entry so historical spend still prices, but loses its route.
   * `requireNativeRoute` is what turns that into a loud failure at call time.
   */
  native: NativeRouteSchema.optional(),
  claudeAgentSdk: NativeSdkRouteSchema.optional(),
  codexSdk: NativeSdkRouteSchema.optional(),
});
export type ModelRoutes = z.infer<typeof ModelRoutesSchema>;

export const ModelStatusSchema = z.enum(["current", "preview", "deprecated"]);
export type ModelStatus = z.infer<typeof ModelStatusSchema>;

/** One reviewed divergence: what upstream published, and what we kept instead. */
export const AcceptedPriceSchema = z.strictObject({
  /** The upstream number the human saw and declined. */
  upstream: z.number().nonnegative(),
  /** The catalog number kept instead, so the pair can be re-verified later. */
  catalog: z.number().nonnegative(),
});
export type AcceptedPrice = z.infer<typeof AcceptedPriceSchema>;

export const ModelEntrySchema = z
  .strictObject({
    id: z.string().min(1),
    provider: ModelCreatorSchema,
    /**
     * A model this repository prices but never calls, such as one a local
     * coding agent logs usage for. It declares no routes, and
     * `requireNativeRoute` refuses it, so `llm-runtime` can never resolve it.
     * `true` or absent; there is no meaningful `false`.
     */
    pricingOnly: z.literal(true).optional(),
    /** Additional model IDs that share this entry's prices and have no routes. */
    pricingAliases: z.array(z.string().min(1)).nonempty().optional(),
    displayName: z.string().min(1),
    description: z.string().optional(),
    pricing: ModelPricingSchema,
    pricingPeriods: z.array(PricingPeriodSchema).optional(),
    contextWindow: z.number().int().positive().optional(),
    /** When true, the sync script will not overwrite contextWindow from upstream sources. */
    pinnedContextWindow: z.boolean().optional(),
    /**
     * A divergence a human looked at and decided to keep, so the sync script
     * stops re-reporting it every week.
     *
     * An acceptance is a claim about a PAIR — "upstream says `upstream`, we
     * deliberately hold `catalog`" — and both halves are checked. Recording only
     * the upstream number would let the catalog side drift away underneath the
     * decision: an intermediate plausible price gets applied, upstream later
     * returns to the accepted number, and the acceptance would then suppress a
     * catalog value nobody ever reviewed. Neither a blanket mute nor a
     * one-sided one is safe; this catalog feeds every cost calculation in the
     * repo, so a repricing must never pass silently.
     */
    acceptedUpstreamPricing: z
      .strictObject({
        input: AcceptedPriceSchema.optional(),
        output: AcceptedPriceSchema.optional(),
        /** Why the catalog value wins. Required — an unexplained mute rots. */
        reason: z.string().min(1),
        /**
         * When the acceptance lapses, as an ISO instant. Required, and not
         * optional on purpose: prices are time-bound, so an acceptance that
         * never expires is the rot this field exists to prevent. A date living
         * only in `reason` is prose the code cannot enforce — if the promotion
         * that justified the divergence is extended, an unexpiring acceptance
         * suppresses it forever with nothing to trigger re-adjudication. Past
         * this instant the divergence is reported again like any other.
         */
        // `offset: true` to match catalog.schema.json's RFC 3339 `date-time` and
        // the Python view. Zod's default accepts only `Z`, so an operator writing
        // a perfectly valid `-07:00` acceptance got a catalog every other
        // consumer reads and TypeScript alone refuses to import. A bare local
        // time stays rejected in all three: this is an instant, and an expiry
        // ambiguous by hours cannot decide whether a divergence is still accepted.
        expiresAt: z.iso.datetime({ offset: true }),
      })
      // An acceptance with neither price is well-formed and inert: `reconcile`
      // matches acceptances per field, so it can never suppress anything. It
      // would sit in the catalog carrying a reason and an expiry, reading like a
      // decision that was made while the divergence it names keeps re-alerting.
      // Omit the block entirely instead.
      .refine(
        (accepted) =>
          accepted.input !== undefined || accepted.output !== undefined,
        {
          error: "acceptedUpstreamPricing needs at least one of input/output",
        },
      )
      .optional(),
    capabilities: ModelCapabilitiesSchema,
    routes: ModelRoutesSchema,
    status: ModelStatusSchema,
    category: z.string().optional(),
  })
  .refine(
    (entry) =>
      entry.pricingOnly !== true || Object.keys(entry.routes).length === 0,
    { error: "a pricingOnly model must declare no routes" },
  )
  .refine(
    (entry) =>
      entry.pricingPeriods === undefined ||
      entry.pricingPeriods.every(
        (period) => period.pricing.modality === entry.pricing.modality,
      ),
    { error: "pricingPeriods modality must match entry.pricing.modality" },
  )
  .refine(
    (entry) => {
      const periods = entry.pricingPeriods;
      if (periods === undefined || periods.length < 2) return true;
      const intervals = periods
        .map(
          (period) =>
            [
              period.effectiveFrom === undefined
                ? Number.NEGATIVE_INFINITY
                : Date.parse(period.effectiveFrom),
              period.effectiveUntil === undefined
                ? Number.POSITIVE_INFINITY
                : Date.parse(period.effectiveUntil),
            ] as const,
        )
        .toSorted((a, b) => a[0] - b[0]);
      for (let i = 1; i < intervals.length; i++) {
        const prev = intervals[i - 1];
        const curr = intervals[i];
        if (prev !== undefined && curr !== undefined && curr[0] < prev[1]) {
          return false;
        }
      }
      return true;
    },
    { error: "pricingPeriods intervals must not overlap" },
  );
export type ModelEntry = z.infer<typeof ModelEntrySchema>;

export const CatalogSchema = z
  .record(z.string(), ModelEntrySchema)
  .refine(
    (cat) => Object.entries(cat).every(([key, entry]) => key === entry.id),
    {
      error: "catalog key must equal entry.id",
    },
  )
  .refine(
    (cat) => {
      const ids = Object.keys(cat);
      ids.push(
        ...Object.values(cat).flatMap((entry) => entry.pricingAliases ?? []),
      );
      return new Set(ids).size === ids.length;
    },
    { error: "pricing aliases must be unique and cannot shadow model IDs" },
  );
export type Catalog = z.infer<typeof CatalogSchema>;

/** The validated catalog, keyed by model id. Throws at import time if `catalog.json` is malformed. */
export const MODELS: Catalog = CatalogSchema.parse(catalogJson);

/** A model id known to the catalog. Validated at runtime (no compile-time literal union — the source is JSON). */
export type ModelId = string;

export function isModelId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(MODELS, id);
}

export function assertModelId(id: string): void {
  if (!isModelId(id)) {
    throw new Error(`Unknown model id: ${id}`);
  }
}

export function getModel(id: string): ModelEntry | undefined {
  return MODELS[id];
}

/**
 * Resolve the pricing in effect for `entry` at instant `at` (defaults to now).
 * Checks bounded `pricingPeriods` (`[effectiveFrom, effectiveUntil)`) before
 * falling back to the model's base `pricing`.
 */
export function resolvePricing(
  entry: ModelEntry,
  at?: Date | string,
): ModelPricing {
  return resolvePricingForEntry(entry, at);
}

export function getPricing(
  id: string,
  at?: Date | string,
): ModelPricing | undefined {
  const entry = getPricingEntry(MODELS, id);
  return entry === undefined ? undefined : resolvePricingForEntry(entry, at);
}

export function getNativeRoute(id: string): NativeRoute | undefined {
  return MODELS[id]?.routes.native;
}

// A provider route is not guaranteed to be unique: a dated snapshot and its
// undated alias can share one upstream model (anthropic's claude-haiku-4.5 is
// reached by both claude-haiku-4-5 and claude-haiku-4-5-20251001). A
// first-match reverse lookup would attribute every dated run to the alias, so
// ambiguous routes resolve to nothing and callers fall back to the raw route
// id — an unresolved route is recoverable, a confidently wrong one is not.
//
// Keyed by provider *and* model id, because two providers may legitimately
// serve the same upstream name (Claude on Anthropic and on Vertex).
function nativeRouteKey(provider: Provider, routeModelId: string): string {
  return `${provider} ${routeModelId}`;
}

const CATALOG_IDS_BY_NATIVE_ROUTE = ((): ReadonlyMap<
  string,
  readonly string[]
> => {
  const byRoute = new Map<string, string[]>();
  for (const model of Object.values(MODELS)) {
    const route = model.routes.native;
    if (route === undefined) continue;
    const key = nativeRouteKey(route.provider, route.modelId);
    const ids = byRoute.get(key) ?? [];
    ids.push(model.id);
    byRoute.set(key, ids);
  }
  return byRoute;
})();

/**
 * Resolve a provider route back to the repository's stable catalog id.
 *
 * Returns undefined when the route is unknown *or* when more than one catalog
 * entry claims it, so attribution never reports the wrong model.
 */
export function modelIdForNativeRoute(
  provider: Provider,
  routeModelId: string,
): string | undefined {
  const ids = CATALOG_IDS_BY_NATIVE_ROUTE.get(
    nativeRouteKey(provider, routeModelId),
  );
  return ids?.length === 1 ? ids[0] : undefined;
}

/** A call resolved a model the catalog only prices; nothing can serve it. */
export class PricingOnlyModelError extends Error {
  override name = "PricingOnlyModelError";

  constructor(readonly modelId: string) {
    super(
      `Model ${modelId} is pricingOnly: it is priced for usage attribution and cannot be called`,
    );
  }
}

export function requireNativeRoute(
  id: string,
  endpoint?: ModelEndpoint,
): NativeRoute {
  const model = getModel(id);
  if (model === undefined) {
    throw new Error(`Unknown model id: ${id}`);
  }
  if (model.pricingOnly === true) {
    throw new PricingOnlyModelError(id);
  }
  const route = model.routes.native;
  if (route === undefined) {
    throw new Error(`Model ${id} has no native provider route`);
  }
  const supported = nativeRouteEndpoints(route);
  if (endpoint !== undefined && !supported.includes(endpoint)) {
    throw new Error(
      `Model ${id} uses ${route.provider} ${supported.join("/")}, not ${endpoint}`,
    );
  }
  return route;
}

/** Per-token (not per-1M) text pricing, for callers that accumulate raw token counts (e.g. monarch). */
export function getPerTokenPricing(
  id: string,
  at?: Date | string,
): { input: number; output: number } | undefined {
  const pricing = getPricing(id, at);
  if (pricing?.modality !== "text") {
    return undefined;
  }
  return {
    input: pricing.input / 1_000_000,
    output: pricing.output / 1_000_000,
  };
}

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

/** Total USD for a text-model turn against an explicit `Catalog`. */
export function costForTextUsageInCatalog(
  catalog: Catalog,
  id: string,
  usage: TextUsage,
): number | undefined {
  return computeTextUsageCost(catalog, id, usage);
}

/**
 * Total USD for a text-model turn. Returns `undefined` for unknown or
 * image-only models, and for a turn this catalog cannot price honestly — a
 * non-standard service tier with no multiplier on file, or a billed server
 * tool with no per-request price.
 */
export function costForTextUsage(
  id: string,
  usage: TextUsage,
): number | undefined {
  return computeTextUsageCost(MODELS, id, usage);
}

/** Price independent requests without combining their context lengths. */
export function costForTextUsageByTurn(
  id: string,
  usages: readonly TextUsage[],
): number | undefined {
  let total = 0;
  for (const usage of usages) {
    const cost = computeTextUsageCost(MODELS, id, usage);
    if (cost === undefined) return undefined;
    total += cost;
  }
  return total;
}

/**
 * Total USD for an OpenAI `/v1/decisions` request.
 *
 * OpenAI's `input_tokens` on `/v1/decisions` includes `cached_tokens` and
 * `cache_write_tokens` as subsets, and output tokens are $0.00 unconditionally.
 */
export function costForDecisionUsage(
  modelId: string,
  usage: DecisionUsage,
): number | undefined {
  return computeDecisionUsageCost(MODELS, modelId, usage);
}

export function allModelIds(): string[] {
  return Object.keys(MODELS);
}

export function modelsByProvider(provider: ModelCreator): ModelEntry[] {
  return Object.values(MODELS).filter((model) => model.provider === provider);
}
