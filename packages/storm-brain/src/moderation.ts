import {
  createLlmRuntime,
  createTextModeration,
  TextModerationError,
  type AggregateLlmUsage,
  type ChoiceProbability,
  type DecisionResult,
  type LlmRuntime,
} from "@shepherdjerred/llm-runtime";
import {
  BrainUpstreamError,
  decisionAggregateUsage,
  type BrainDecision,
} from "./decision.ts";
import {
  CONTEXT_REVIEW_THRESHOLDS,
  CONTEXTUAL_MODERATION_SYSTEM_PROMPT,
  MODERATION_DECISION_QUESTIONS,
  moderationReason,
} from "./moderation-policy.ts";
import {
  ContentVerdictSchema,
  type ContentVerdict,
  type ModerationRequest,
  type ModerationResponse,
} from "./moderation-schema.ts";

const LINK =
  /https?:\/\/|www\.|discord\s*\.\s*(?:gg|com\/invite)\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+\.(?:com|net|org|gg|io|me|xyz)\b/iu;

export const PROMOTION =
  /\b(?:play|mc|join|connect)\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?\b|\bdiscord\s*(?:gg|invite|code|server)\b|\b(?:join|visit|check\s+out)\s+(?:my|our)\s+(?:server|discord|realm|smp|network)\b|\badvertis\w*\b|\b(?:paypal|venmo|cashapp|zelle|crypto|usdt|btc)\b|\B\$\d+\b|\b(?:dm|pm|add)\s+me\s+to\s+(?:buy|sell|trade)\b/iu;

const DEFAULT_DECISIONS_MODEL = "gpt-6-luna";

const MODERATION_TIMEOUT_MS = 5000;

type FlaggedCategory = Exclude<ContentVerdict["category"], "none">;

export type Moderate = (
  request: ModerationRequest,
) => Promise<BrainDecision<ModerationResponse>>;
export type ContextCheck = (
  request: ModerationRequest,
) => Promise<BrainDecision<ContentVerdict>>;

export type CreateModerationOptions = {
  credentials: Parameters<typeof createTextModeration>[0]["credentials"];
  decisionsModel?: string | undefined;
  contextModel?: string | undefined;
  contextual?: ContextCheck | undefined;
  runtime?: LlmRuntime | undefined;
  timeoutMs?: number | undefined;
  fetcher?: ((url: string, init: RequestInit) => Promise<Response>) | undefined;
};

type ResolvedContextual = {
  verdict: ContentVerdict;
  model: string;
  usage: AggregateLlmUsage;
};

type PendingContextual =
  | { kind: "override"; result: BrainDecision<ContentVerdict>; model: string }
  | { kind: "decision"; result: DecisionResult };

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function settlePromise<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error: unknown) {
    return { ok: false, error };
  }
}

function freeUsage(): AggregateLlmUsage {
  return {
    tokens: {
      input: 0,
      output: 0,
      cachedInput: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 0,
    },
    catalogCostUsd: 0,
  };
}

type ScoreSignal = keyof typeof CONTEXT_REVIEW_THRESHOLDS;

/** Ties go to the earlier, more specific signal. */
const SIGNALS: readonly ScoreSignal[] = [
  "hate",
  "threat",
  "sexualOrSelfHarm",
  "harassment",
];

const SIGNAL_CATEGORY: Record<ScoreSignal, FlaggedCategory> = {
  hate: "hate",
  threat: "threat",
  sexualOrSelfHarm: "harassment",
  harassment: "harassment",
};

function scoreBreakdown(
  scores: Record<string, number>,
): Record<ScoreSignal, number> & { highest: number } {
  const hate = Math.max(scores["hate"] ?? 0, scores["hate/threatening"] ?? 0);
  const threat = Math.max(
    scores["hate/threatening"] ?? 0,
    scores["harassment/threatening"] ?? 0,
  );
  const sexualOrSelfHarm = Math.max(
    0,
    ...Object.entries(scores)
      .filter(
        ([category]) =>
          category.startsWith("sexual") || category.startsWith("self-harm"),
      )
      .map(([, score]) => score),
  );
  const harassment = scores["harassment"] ?? 0;
  const highest = Math.max(hate, threat, sexualOrSelfHarm, harassment);
  return { hate, threat, sexualOrSelfHarm, harassment, highest };
}

/** The strongest provider signal that reaches its review threshold, if any. */
export function contextReviewSignal(
  scores: Record<string, number>,
): ScoreSignal | undefined {
  const breakdown = scoreBreakdown(scores);
  let strongest: ScoreSignal | undefined;
  for (const signal of SIGNALS) {
    if (breakdown[signal] < CONTEXT_REVIEW_THRESHOLDS[signal]) continue;
    if (strongest === undefined || breakdown[signal] > breakdown[strongest]) {
      strongest = signal;
    }
  }
  return strongest;
}

function inferFlaggedCategory(
  scores: Record<string, number>,
  visibleText: string,
): FlaggedCategory | undefined {
  const signal = contextReviewSignal(scores);
  if (signal !== undefined) return SIGNAL_CATEGORY[signal];
  return LINK.test(visibleText) || PROMOTION.test(visibleText)
    ? "advertising"
    : undefined;
}

function highestNonNoneCategory(
  probabilities: readonly ChoiceProbability[],
): FlaggedCategory {
  let bestCategory: FlaggedCategory | undefined;
  let bestProbability = 0;
  for (const entry of probabilities) {
    if (entry.value === "none") continue;
    const parsed = ContentVerdictSchema.shape.category.safeParse(entry.value);
    if (
      parsed.success &&
      parsed.data !== "none" &&
      entry.probability > bestProbability
    ) {
      bestCategory = parsed.data;
      bestProbability = entry.probability;
    }
  }
  return bestCategory ?? "spam";
}

function mapModerationDecision(
  result: DecisionResult,
  flaggedCategory: FlaggedCategory = "spam",
): ResolvedContextual {
  const usage = decisionAggregateUsage(result);
  const decisionAnswer = result.answerByName("decision");
  const categoryAnswer = result.answerByName("category");
  if (decisionAnswer === undefined || categoryAnswer === undefined) {
    throw new BrainUpstreamError("Contextual content review failed", usage);
  }
  if (decisionAnswer.type === "refusal" || categoryAnswer.type === "refusal") {
    return {
      verdict: {
        decision: "review",
        category: flaggedCategory,
        confidence: 1,
        reason: "Content requires staff review.",
      },
      model: result.model,
      usage,
    };
  }
  if (decisionAnswer.type !== "choice" || categoryAnswer.type !== "choice") {
    throw new BrainUpstreamError("Contextual content review failed", usage);
  }
  const parsedDecision = ContentVerdictSchema.shape.decision.safeParse(
    decisionAnswer.choice,
  );
  const parsedCategory = ContentVerdictSchema.shape.category.safeParse(
    categoryAnswer.choice,
  );
  if (!parsedDecision.success || !parsedCategory.success) {
    throw new BrainUpstreamError("Contextual content review failed", usage);
  }

  const decision = parsedDecision.data;
  let category = parsedCategory.data;
  if (decision === "allow") {
    category = "none";
  } else if (category === "none") {
    category = highestNonNoneCategory(categoryAnswer.probabilities);
  }

  return {
    verdict: {
      decision,
      category,
      confidence: decisionAnswer.confidence,
      reason: moderationReason(decision, category),
    },
    model: result.model,
    usage,
  };
}

function unwrapModeration(
  settled: Settled<{ model: string; scores: Record<string, number> }>,
): { model: string; scores: Record<string, number> } {
  if (settled.ok) return settled.value;
  const message =
    settled.error instanceof TextModerationError
      ? settled.error.message
      : "Moderation failed";
  throw new BrainUpstreamError(message, undefined, { cause: settled.error });
}

function upstreamUsage(error: unknown): AggregateLlmUsage | undefined {
  return error instanceof BrainUpstreamError ? error.usage : undefined;
}

function finalizeContextual(
  settled: Settled<PendingContextual>,
  flaggedCategory: FlaggedCategory | undefined,
): ResolvedContextual {
  if (!settled.ok) {
    throw new BrainUpstreamError(
      "Contextual content review failed",
      upstreamUsage(settled.error),
      { cause: settled.error },
    );
  }
  if (settled.value.kind === "override") {
    return {
      verdict: settled.value.result.response,
      model: settled.value.model,
      usage: settled.value.result.usage,
    };
  }
  return mapModerationDecision(settled.value.result, flaggedCategory);
}

function buildContextualResponse(
  parsed: { model: string; scores: Record<string, number> },
  contextual: ResolvedContextual,
): BrainDecision<ModerationResponse> {
  return {
    response: {
      version: 1,
      ...contextual.verdict,
      model: `${parsed.model}+${contextual.model}`,
      costMicros: Math.round(contextual.usage.catalogCostUsd * 1_000_000),
      scores: parsed.scores,
    },
    usage: contextual.usage,
  };
}

function createDefaultContextualSender(
  options: CreateModerationOptions,
  decisionsModel: string,
  timeoutMs: number,
): (request: ModerationRequest) => Promise<PendingContextual> {
  const customFetcher = options.fetcher;
  const runtime =
    options.runtime ??
    createLlmRuntime({
      credentials: options.credentials,
      service: "storm-brain",
      appName: "storm-brain",
      ...(customFetcher === undefined
        ? {}
        : {
            fetch: (input, init) => {
              const url =
                typeof input === "string"
                  ? input
                  : input instanceof URL
                    ? input.toString()
                    : input.url;
              return customFetcher(url, init ?? {});
            },
          }),
    });

  return async (request) => {
    const result = await runtime.decide({
      model: decisionsModel,
      workload: "moderate",
      promptCacheKey: "storm-brain:moderate:v2",
      input: [
        {
          role: "developer",
          content: [
            {
              type: "input_text",
              text: CONTEXTUAL_MODERATION_SYSTEM_PROMPT,
              prompt_cache_breakpoint: { mode: "explicit" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "input_json",
              data: {
                surface: request.surface,
                audience: request.audience,
                authorId: request.authorId,
                authorName: request.authorName,
                text: request.text,
                context: request.context,
              },
            },
          ],
        },
      ],
      questions: MODERATION_DECISION_QUESTIONS,
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    return { kind: "decision", result };
  };
}

/** Dedicated classifier for every submission; Decisions API handles contextual review. No prompt logging. */
export function createModeration(options: CreateModerationOptions): Moderate {
  const decisionsModel =
    options.decisionsModel ?? options.contextModel ?? DEFAULT_DECISIONS_MODEL;
  const timeoutMs = Math.min(
    options.timeoutMs ?? MODERATION_TIMEOUT_MS,
    MODERATION_TIMEOUT_MS,
  );
  const classify = createTextModeration({
    credentials: options.credentials,
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
  });

  const customContextual = options.contextual;
  const startContextual: (
    request: ModerationRequest,
  ) => Promise<PendingContextual> =
    customContextual === undefined
      ? createDefaultContextualSender(options, decisionsModel, timeoutMs)
      : async (request) => ({
          kind: "override",
          result: await customContextual(request),
          model: decisionsModel,
        });

  return async (request) => {
    const visibleText = `${request.authorName}: ${request.text}`;
    const preNeedsContext =
      LINK.test(visibleText) ||
      PROMOTION.test(visibleText) ||
      request.surface === "ticket";

    if (preNeedsContext) {
      const [moderationSettled, contextualSettled] = await Promise.all([
        settlePromise(classify(visibleText)),
        settlePromise(startContextual(request)),
      ]);
      const parsed = unwrapModeration(moderationSettled);
      const contextual = finalizeContextual(
        contextualSettled,
        inferFlaggedCategory(parsed.scores, visibleText),
      );
      return buildContextualResponse(parsed, contextual);
    }

    const parsed = unwrapModeration(await settlePromise(classify(visibleText)));
    const { scores } = parsed;
    if (contextReviewSignal(scores) !== undefined) {
      const contextualSettled = await settlePromise(startContextual(request));
      const contextual = finalizeContextual(
        contextualSettled,
        inferFlaggedCategory(scores, visibleText),
      );
      return buildContextualResponse(parsed, contextual);
    }

    return {
      response: {
        version: 1,
        decision: "allow",
        category: "none",
        confidence: 1 - scoreBreakdown(scores).highest,
        reason: "No actionable content signal.",
        model: parsed.model,
        costMicros: 0,
        scores,
      },
      usage: freeUsage(),
    };
  };
}
