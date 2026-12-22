import {
  createLlmRuntime,
  providerCredentialsFromEnv,
  type DecisionRequest,
  type DecisionResult,
  type LlmRuntime,
} from "@shepherdjerred/llm-runtime";
import {
  buildVariantDecisionInput,
  buildVariantPredicateQuestions,
  type VariantCandidateInput,
  type VariantDecisionCacheStore,
} from "./decision-prompts.ts";

export const VARIANT_DECISION_MODEL = "gpt-6-luna";
export const VARIANT_DECISION_WORKLOAD = "media.variant.match";
export const VARIANT_DECISION_THRESHOLD = 0.65;
export const VARIANT_DECISION_BATCH_SIZE = 400;

export type VariantDecisionClient = Pick<LlmRuntime, "decide">;

export type VariantDecision = {
  candidateKey: string;
  matched: boolean;
  confidence: number;
  cached: boolean;
  evaluated: boolean;
  model: string | null;
};

export type EvaluateVariantCandidatesInput = {
  db: VariantDecisionCacheStore;
  decisionClient: VariantDecisionClient | null;
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  year: number | null;
  variant: string | null | undefined;
  candidates: readonly VariantCandidateInput[];
  now?: () => Date;
};

export type EvaluateVariantCandidatesResult = {
  normalizedVariant: string | null;
  decisions: VariantDecision[];
  llmCalls: number;
};

/** Trims, collapses whitespace, and lowercases a variant string; null when empty. */
export function normalizeVariant(
  variant: string | null | undefined,
): string | null {
  if (variant === null || variant === undefined) return null;
  const normalized = variant.trim().replaceAll(/\s+/gu, " ").toLowerCase();
  return normalized.length === 0 ? null : normalized;
}

function passthroughDecisions(
  candidates: readonly VariantCandidateInput[],
): VariantDecision[] {
  return candidates.map((candidate) => ({
    candidateKey: candidate.candidateKey,
    matched: true,
    confidence: 1,
    cached: false,
    evaluated: false,
    model: null,
  }));
}

function extractProbability(
  result: DecisionResult,
  questionName: string,
): number {
  const answer = result.answerByName(questionName);
  if (answer?.type !== "predicate") return 0;
  return answer.probability;
}

async function evaluateChunk(input: {
  db: VariantDecisionCacheStore;
  decisionClient: VariantDecisionClient;
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  year: number | null;
  variant: string;
  normalizedVariant: string;
  chunk: readonly VariantCandidateInput[];
  decidedAt: Date;
}): Promise<Map<string, VariantDecision>> {
  const { questions, questionToKey } = buildVariantPredicateQuestions(
    input.variant,
    input.chunk,
  );
  const request: DecisionRequest = {
    model: VARIANT_DECISION_MODEL,
    workload: VARIANT_DECISION_WORKLOAD,
    input: buildVariantDecisionInput({
      kind: input.kind,
      title: input.title,
      year: input.year,
      variant: input.variant,
      candidates: input.chunk,
    }),
    questions,
  };
  const response = await input.decisionClient.decide(request);
  const resolved = new Map<string, VariantDecision>();
  for (const [questionName, candidateKey] of questionToKey.entries()) {
    const confidence = extractProbability(response, questionName);
    const matched = confidence >= VARIANT_DECISION_THRESHOLD;
    await input.db.variantDecisionCache.upsert({
      where: {
        kind_tmdbId_normalizedVariant_candidateKey: {
          kind: input.kind,
          tmdbId: input.tmdbId,
          normalizedVariant: input.normalizedVariant,
          candidateKey,
        },
      },
      create: {
        kind: input.kind,
        tmdbId: input.tmdbId,
        normalizedVariant: input.normalizedVariant,
        candidateKey,
        matched,
        confidence,
        model: response.model,
        decidedAt: input.decidedAt,
      },
      update: {
        matched,
        confidence,
        model: response.model,
        decidedAt: input.decidedAt,
      },
    });
    resolved.set(candidateKey, {
      candidateKey,
      matched,
      confidence,
      cached: false,
      evaluated: true,
      model: response.model,
    });
  }
  return resolved;
}

function uniqueByKey(
  candidates: readonly VariantCandidateInput[],
): VariantCandidateInput[] {
  const seen = new Set<string>();
  const unique: VariantCandidateInput[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.candidateKey)) continue;
    seen.add(candidate.candidateKey);
    unique.push(candidate);
  }
  return unique;
}

/**
 * Evaluates tracker candidates against a plaintext variant using
 * `@shepherdjerred/llm-runtime` (`gpt-6-luna`) with DB caching.
 * Makes ZERO LLM calls when `variant` is blank/null.
 */
export async function evaluateVariantCandidates(
  input: EvaluateVariantCandidatesInput,
): Promise<EvaluateVariantCandidatesResult> {
  const normalizedVariant = normalizeVariant(input.variant);
  if (normalizedVariant === null || input.candidates.length === 0) {
    return {
      normalizedVariant,
      decisions: passthroughDecisions(input.candidates),
      llmCalls: 0,
    };
  }
  const distinct = uniqueByKey(input.candidates);
  const cachedRows = await input.db.variantDecisionCache.findMany({
    where: {
      kind: input.kind,
      tmdbId: input.tmdbId,
      normalizedVariant,
      candidateKey: { in: distinct.map((candidate) => candidate.candidateKey) },
    },
  });
  const byKey = new Map<string, VariantDecision>(
    cachedRows.map((row) => [
      row.candidateKey,
      {
        candidateKey: row.candidateKey,
        matched: row.matched,
        confidence: row.confidence,
        cached: true,
        evaluated: true,
        model: row.model,
      },
    ]),
  );
  const uncached = distinct.filter(
    (candidate) => !byKey.has(candidate.candidateKey),
  );
  let llmCalls = 0;
  if (uncached.length > 0 && input.decisionClient !== null) {
    const decidedAt = (input.now ?? (() => new Date()))();
    const rawVariant = input.variant?.trim() ?? normalizedVariant;
    for (let i = 0; i < uncached.length; i += VARIANT_DECISION_BATCH_SIZE) {
      const chunkResults = await evaluateChunk({
        db: input.db,
        decisionClient: input.decisionClient,
        kind: input.kind,
        tmdbId: input.tmdbId,
        title: input.title,
        year: input.year,
        variant: rawVariant,
        normalizedVariant,
        chunk: uncached.slice(i, i + VARIANT_DECISION_BATCH_SIZE),
        decidedAt,
      });
      llmCalls += 1;
      for (const [key, decision] of chunkResults.entries())
        byKey.set(key, decision);
    }
  }
  const decisions = input.candidates.map(
    (candidate): VariantDecision =>
      byKey.get(candidate.candidateKey) ?? {
        candidateKey: candidate.candidateKey,
        matched: true,
        confidence: 1,
        cached: false,
        evaluated: false,
        model: null,
      },
  );
  return { normalizedVariant, decisions, llmCalls };
}

/**
 * Builds an `@shepherdjerred/llm-runtime` decision client for Media when gateway
 * or OpenAI credentials are configured; returns `null` in unconfigured local/test runs.
 */
export function createMediaVariantDecisionClient(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): VariantDecisionClient | null {
  const credentials = providerCredentialsFromEnv(env);
  if (credentials.gateway === undefined && credentials.openai === undefined) {
    return null;
  }
  return createLlmRuntime({
    service: "media",
    appName: "media",
    credentials,
  });
}
