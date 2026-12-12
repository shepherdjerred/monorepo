import {
  decodeFields,
  fieldBytes,
  fieldBytesAll,
  fieldText,
  fieldVarint,
  type ProtoField,
} from "./antigravity-protobuf.ts";
import { modelNameFromId, normalizeModelName } from "./antigravity-models.ts";
import { type UsageCounts } from "@shepherdjerred/toolkit/lib/history/usage-cost.ts";

// Field numbers below are transcribed from ccusage's Rust adapter
// (`rust/adapters/antigravity/src/parser.rs`), the only known-correct
// decoding of Antigravity's undocumented local protobuf schema.

function decodeTimestamp(bytes: Uint8Array): number | null {
  const fields = decodeFields(bytes);
  const seconds = fieldVarint(fields, 1);
  if (seconds === undefined || seconds <= 0) {
    return null;
  }
  const nanos = Math.min(fieldVarint(fields, 2) ?? 0, 999_999_999);
  return seconds * 1000 + Math.floor(nanos / 1_000_000);
}

export function trajectoryTimestampMs(blob: Uint8Array): number | null {
  const fields = decodeFields(blob);
  const timestampBytes = fieldBytes(fields, 2);
  return timestampBytes === undefined ? null : decodeTimestamp(timestampBytes);
}

// Google Vertex, Google Gemini, Google "Evergreen".
const GOOGLE_PROVIDER_IDS: ReadonlySet<number> = new Set([3, 24, 30]);

function pricingCandidates(
  modelName: string,
  provider: number | undefined,
): readonly string[] {
  const candidates = [modelName];
  if (provider !== undefined && GOOGLE_PROVIDER_IDS.has(provider)) {
    candidates.push(
      `google/${modelName}`,
      `gemini/${modelName}`,
      `vertex_ai/${modelName}`,
      `openrouter/google/${modelName}`,
    );
  }
  return candidates;
}

export type UsageEvent = {
  readonly modelCandidates: readonly string[];
  readonly usage: UsageCounts;
  /** Provider response/generation id from `ModelUsage` field 7/11/12, used to deduplicate attempts across `gen_metadata` and `steps`. */
  readonly responseId: string | undefined;
  /** True when the resolved model name is an explicit model id rather than `"unknown"` or an unmapped numeric placeholder. */
  readonly hasExplicitModelName: boolean;
};

function isExplicitModelName(modelName: string): boolean {
  return (
    modelName !== "unknown" &&
    !modelName.startsWith("model_placeholder_") &&
    !modelName.startsWith("antigravity-model-")
  );
}

function reconciledUsageCounts(raw: {
  readonly inputTokens: number;
  readonly totalOutputTokens: number;
  readonly cacheCreationTokens: number;
  readonly cacheReadTokens: number;
  readonly reasoningTokensRaw: number;
  readonly visibleOutputTokens: number;
}): UsageCounts | null {
  const allZero =
    raw.inputTokens === 0 &&
    raw.totalOutputTokens === 0 &&
    raw.cacheCreationTokens === 0 &&
    raw.cacheReadTokens === 0 &&
    raw.reasoningTokensRaw === 0 &&
    raw.visibleOutputTokens === 0;
  if (allZero) {
    return null;
  }
  // Gemini reports visible output and reasoning ("thoughts") as separate,
  // additive fields — unlike Codex/Grok, where the reported output count
  // already includes reasoning. `totalOutput` reconciles the two raw fields
  // into the true billable output count; `catalogCost` prices `outputTokens`
  // alone, so it must be that total, with `reasoningTokens` reported only as
  // an informational subset — never dropped from billing.
  const totalOutput = Math.max(
    raw.totalOutputTokens,
    raw.visibleOutputTokens + raw.reasoningTokensRaw,
  );
  const reasoningTokens = Math.min(raw.reasoningTokensRaw, totalOutput);
  return {
    inputTokens: raw.inputTokens,
    outputTokens: totalOutput,
    cacheReadTokens: raw.cacheReadTokens,
    cacheCreationTokens: raw.cacheCreationTokens,
    cachedInputTokens: 0,
    reasoningTokens,
  };
}

type ModelFallback = {
  readonly modelName: string | undefined;
  readonly provider: number | undefined;
};

function modelNameFromFields(
  fields: readonly ProtoField[],
  modelIdField: number,
  textFieldA: number,
  textFieldB: number,
): string | undefined {
  const text = fieldText(fields, textFieldA) ?? fieldText(fields, textFieldB);
  if (text !== undefined) {
    return text;
  }
  const modelId = fieldVarint(fields, modelIdField);
  return modelId === undefined || modelId === 0
    ? undefined
    : modelNameFromId(modelId);
}

/**
 * Decode one `ModelUsage` submessage into a usage event. `preferOwnModelId`
 * is true only for retry attempts: a retry's own `model_id` can legitimately
 * name a different (fallback) model than the generation's outer descriptor,
 * whereas the primary usage's own `model_id` always matches the outer
 * descriptor when both are present (verified against real local data), so
 * the outer text name — more precise than the numeric id table — wins there.
 */
function usageEventFromModelUsage(
  bytes: Uint8Array,
  fallback: ModelFallback,
  preferOwnModelId: boolean,
): UsageEvent | null {
  const fields = decodeFields(bytes);
  const usageModelId = fieldVarint(fields, 1);
  const ownModelName =
    usageModelId === undefined || usageModelId === 0
      ? undefined
      : modelNameFromId(usageModelId);
  const rawModelName = preferOwnModelId
    ? (ownModelName ?? fallback.modelName)
    : (fallback.modelName ?? ownModelName);
  const modelName =
    rawModelName === undefined ? "unknown" : normalizeModelName(rawModelName);

  const provider = fieldVarint(fields, 6);
  const effectiveProvider =
    provider === undefined || provider === 0 ? fallback.provider : provider;

  const usage = reconciledUsageCounts({
    inputTokens: fieldVarint(fields, 2) ?? 0,
    totalOutputTokens: fieldVarint(fields, 3) ?? 0,
    cacheCreationTokens: fieldVarint(fields, 4) ?? 0,
    cacheReadTokens: fieldVarint(fields, 5) ?? 0,
    reasoningTokensRaw: fieldVarint(fields, 9) ?? 0,
    visibleOutputTokens: fieldVarint(fields, 10) ?? 0,
  });
  if (usage === null) {
    return null;
  }
  const responseId =
    fieldText(fields, 7) ?? fieldText(fields, 11) ?? fieldText(fields, 12);
  return {
    modelCandidates: pricingCandidates(modelName, effectiveProvider),
    usage,
    responseId,
    hasExplicitModelName: isExplicitModelName(modelName),
  };
}

export type GenerationRowResult = {
  readonly events: readonly UsageEvent[];
  readonly timestampMs: number | null;
  /** True when `timestampMs` came from the row itself rather than `trajectoryFallbackMs`. */
  readonly hasExplicitTimestamp: boolean;
};

function retryFallbackFromPrimary(
  fallback: ModelFallback,
  primary: UsageEvent,
): ModelFallback {
  const modelName = primary.modelCandidates[0];
  if (
    fallback.modelName !== undefined ||
    modelName === undefined ||
    modelName === "unknown"
  ) {
    return fallback;
  }
  return { modelName, provider: fallback.provider };
}

function recordUniqueEvent(
  event: UsageEvent | null,
  events: UsageEvent[],
  seenResponseIds: Set<string>,
): void {
  if (event === null) {
    return;
  }
  if (event.responseId !== undefined) {
    if (seenResponseIds.has(event.responseId)) {
      return;
    }
    seenResponseIds.add(event.responseId);
  }
  events.push(event);
}

function eventsFromUsageAndRetries(
  usageBytes: Uint8Array | undefined,
  retryBytesList: readonly Uint8Array[],
  fallback: ModelFallback,
): UsageEvent[] {
  const events: UsageEvent[] = [];
  const seenResponseIds = new Set<string>();
  const primary =
    usageBytes === undefined
      ? null
      : usageEventFromModelUsage(usageBytes, fallback, false);
  recordUniqueEvent(primary, events, seenResponseIds);
  const retryFallback =
    primary === null ? fallback : retryFallbackFromPrimary(fallback, primary);
  for (const retryBytes of retryBytesList) {
    const retryUsageBytes = fieldBytes(decodeFields(retryBytes), 2);
    if (retryUsageBytes === undefined) {
      continue;
    }
    // `gen_metadata.f17` and `steps.f28` record all attempts including the
    // final successful attempt already present in `f4`/`f9`. Skip any entry
    // whose `response_id` was already emitted for this row.
    const event = usageEventFromModelUsage(
      retryUsageBytes,
      retryFallback,
      true,
    );
    recordUniqueEvent(event, events, seenResponseIds);
  }
  return events;
}

export function usageEventsFromGenMetadata(
  blob: Uint8Array,
  trajectoryFallbackMs: number | null,
): GenerationRowResult {
  const topFields = decodeFields(blob);
  const chatModelBytes = fieldBytes(topFields, 1);
  if (chatModelBytes === undefined) {
    return {
      events: [],
      timestampMs: trajectoryFallbackMs,
      hasExplicitTimestamp: false,
    };
  }
  const chatModelFields = decodeFields(chatModelBytes);

  const fallback: ModelFallback = {
    modelName: modelNameFromFields(chatModelFields, 3, 19, 21),
    provider: undefined,
  };

  let ownTimestampMs: number | null = null;
  const generationInfoBytes = fieldBytes(chatModelFields, 9);
  if (generationInfoBytes !== undefined) {
    const timestampBytes = fieldBytes(decodeFields(generationInfoBytes), 4);
    if (timestampBytes !== undefined) {
      ownTimestampMs = decodeTimestamp(timestampBytes);
    }
  }

  const events = eventsFromUsageAndRetries(
    fieldBytes(chatModelFields, 4),
    fieldBytesAll(chatModelFields, 17),
    fallback,
  );
  return {
    events,
    timestampMs: ownTimestampMs ?? trajectoryFallbackMs,
    hasExplicitTimestamp: ownTimestampMs !== null,
  };
}

function stepModelFallback(fields: readonly ProtoField[]): ModelFallback {
  const modelInfoBytes = fieldBytes(fields, 24);
  if (modelInfoBytes === undefined) {
    return { modelName: undefined, provider: undefined };
  }
  const modelInfoFields = decodeFields(modelInfoBytes);
  const providerRaw = fieldVarint(modelInfoFields, 7);
  return {
    modelName: modelNameFromFields(modelInfoFields, 1, 12, 8),
    provider:
      providerRaw === undefined || providerRaw === 0 ? undefined : providerRaw,
  };
}

export function usageEventsFromStep(
  blob: Uint8Array,
  trajectoryFallbackMs: number | null,
): GenerationRowResult {
  const fields = decodeFields(blob);
  const fallback = stepModelFallback(fields);

  const timestampBytes = fieldBytes(fields, 8) ?? fieldBytes(fields, 1);
  const ownTimestampMs =
    timestampBytes === undefined ? null : decodeTimestamp(timestampBytes);

  const events = eventsFromUsageAndRetries(
    fieldBytes(fields, 9),
    fieldBytesAll(fields, 28),
    fallback,
  );
  return {
    events,
    timestampMs: ownTimestampMs ?? trajectoryFallbackMs,
    hasExplicitTimestamp: ownTimestampMs !== null,
  };
}
