/** Pricing shapes for every billing modality in `catalog.json`. */
import { z } from "zod";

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
export const CacheTtlSchema = z.enum(["5m", "30m", "1h", "12h"]);
export type CacheTtl = z.infer<typeof CacheTtlSchema>;

/**
 * The billing tier a request ran under, as the provider reports it back.
 * `batch` and `flex` are discounts; `priority`, `fast` and `ultrafast` are premiums;
 * `incentivized` may be 0. OpenAI renamed Priority to Fast: GPT-5.6 and earlier
 * report `priority`, later models report `fast`, and both bill the same.
 */
export const ServiceTierSchema = z.enum([
  "standard",
  "priority",
  "fast",
  "ultrafast",
  "batch",
  "flex",
  "incentivized",
]);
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
      "30m": z.number().nonnegative().optional(),
      "1h": z.number().nonnegative().optional(),
      "12h": z.number().nonnegative().optional(),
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
      fast: z.number().positive().optional(),
      ultrafast: z.number().positive().optional(),
      batch: z.number().positive().optional(),
      flex: z.number().positive().optional(),
      incentivized: z.number().nonnegative().optional(),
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

/** Audio transcription billed per hour of audio (with optional minimum billable duration). */
export const AudioDurationPricingSchema = z.strictObject({
  modality: z.literal("audio_duration"),
  perHourUsd: z.number().nonnegative(),
  minBillableSeconds: z.number().nonnegative().optional(),
});
export type AudioDurationPricing = z.infer<typeof AudioDurationPricingSchema>;

/** Audio generation (TTS) billed per 1M input characters and/or per 1M text/audio tokens. */
export const AudioGenerationPricingSchema = z
  .strictObject({
    modality: z.literal("audio_generation"),
    perMillionInputChars: z.number().nonnegative().optional(),
    audioOutputPerMillionTokens: z.number().nonnegative().optional(),
    textInputPerMillionTokens: z.number().nonnegative().optional(),
  })
  .refine(
    (p) =>
      p.perMillionInputChars !== undefined ||
      p.audioOutputPerMillionTokens !== undefined ||
      p.textInputPerMillionTokens !== undefined,
    { error: "audio_generation pricing requires at least one rate" },
  );
export type AudioGenerationPricing = z.infer<
  typeof AudioGenerationPricingSchema
>;

/** Explicitly complimentary model ($0.00 catalog rate, e.g. moderation endpoints). */
export const FreePricingSchema = z.strictObject({
  modality: z.literal("free"),
});
export type FreePricing = z.infer<typeof FreePricingSchema>;

export const ModelPricingSchema = z.discriminatedUnion("modality", [
  TextPricingSchema,
  ImagePricingSchema,
  AudioDurationPricingSchema,
  AudioGenerationPricingSchema,
  FreePricingSchema,
]);
export type ModelPricing = z.infer<typeof ModelPricingSchema>;
