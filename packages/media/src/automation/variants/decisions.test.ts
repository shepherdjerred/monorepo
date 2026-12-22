import { describe, expect, test, vi } from "vitest";
import type {
  DecisionAnswer,
  DecisionRequest,
  DecisionResult,
} from "@shepherdjerred/llm-runtime";
import {
  VARIANT_DECISION_BATCH_SIZE,
  VARIANT_DECISION_MODEL,
  createMediaVariantDecisionClient,
  evaluateVariantCandidates,
  normalizeVariant,
  type VariantDecisionClient,
} from "./decisions.ts";
import type {
  VariantCandidateInput,
  VariantDecisionCacheStore,
} from "./decision-prompts.ts";

type CachedDecisionRow = {
  id: string;
  kind: string;
  tmdbId: number;
  normalizedVariant: string;
  candidateKey: string;
  matched: boolean;
  confidence: number;
  model: string;
  decidedAt: Date;
};

function decisionKeyOf(
  kind: string,
  tmdbId: number,
  normalizedVariant: string,
  candidateKey: string,
) {
  return `${kind}:${String(tmdbId)}:${normalizedVariant}:${candidateKey}`;
}

function createInMemoryDecisionDb() {
  const rows = new Map<string, CachedDecisionRow>();
  const db: VariantDecisionCacheStore = {
    variantDecisionCache: {
      findMany: ({ where }) => {
        const hits: CachedDecisionRow[] = [];
        for (const candidateKey of where.candidateKey.in) {
          const hit = rows.get(
            decisionKeyOf(
              where.kind,
              where.tmdbId,
              where.normalizedVariant,
              candidateKey,
            ),
          );
          if (hit !== undefined) hits.push(hit);
        }
        return Promise.resolve(hits);
      },
      upsert: ({ where, create, update }) => {
        const scope = where.kind_tmdbId_normalizedVariant_candidateKey;
        const key = decisionKeyOf(
          scope.kind,
          scope.tmdbId,
          scope.normalizedVariant,
          scope.candidateKey,
        );
        const existing = rows.get(key);
        const saved: CachedDecisionRow =
          existing === undefined
            ? { id: `dec-${key}`, ...create }
            : { ...existing, ...update };
        rows.set(key, saved);
        return Promise.resolve(saved);
      },
    },
  };
  return { db, rows };
}

function makeDecisionResult(
  answers: readonly DecisionAnswer[],
  model = VARIANT_DECISION_MODEL,
): DecisionResult {
  return {
    model,
    answers,
    answerByName: (name) => answers.find((answer) => answer.name === name),
    usage: {
      inputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 100,
    },
    catalogCostUsd: 0.0001,
  };
}

describe("normalizeVariant", () => {
  test("trims, collapses whitespace, lowercases, and maps blank strings to null", () => {
    expect(normalizeVariant(null)).toBeNull();
    expect(normalizeVariant(undefined)).toBeNull();
    expect(normalizeVariant("   \t\n  ")).toBeNull();
    expect(normalizeVariant("  Peacock   Superfan  Episodes ")).toBe(
      "peacock superfan episodes",
    );
  });
});

describe("evaluateVariantCandidates", () => {
  test("makes ZERO LLM calls when variant is blank or null", async () => {
    const { db } = createInMemoryDecisionDb();
    const decide = vi.fn<VariantDecisionClient["decide"]>();
    const candidates: VariantCandidateInput[] = [
      { candidateKey: "knaben:1", title: "Blade.Runner.1982.1080p.BluRay" },
      {
        candidateKey: "knaben:2",
        title: "Blade.Runner.1982.Final.Cut.2160p.REMUX",
      },
    ];

    for (const blank of [null, undefined, "", "   "]) {
      const result = await evaluateVariantCandidates({
        db,
        decisionClient: { decide },
        kind: "movie",
        tmdbId: 78,
        title: "Blade Runner",
        year: 1982,
        variant: blank,
        candidates,
      });
      expect(result.normalizedVariant).toBeNull();
      expect(result.llmCalls).toBe(0);
      expect(result.decisions).toEqual([
        {
          candidateKey: "knaben:1",
          matched: true,
          confidence: 1,
          cached: false,
          evaluated: false,
          model: null,
        },
        {
          candidateKey: "knaben:2",
          matched: true,
          confidence: 1,
          cached: false,
          evaluated: false,
          model: null,
        },
      ]);
    }
    expect(decide).not.toHaveBeenCalled();
  });

  test("batches all uncached candidates into ONE gpt-6-luna decision call, applies 0.65 threshold, and caches hits on 2nd call", async () => {
    const { db, rows } = createInMemoryDecisionDb();
    const decide = vi.fn<VariantDecisionClient["decide"]>((req) => {
      expect(req.model).toBe("gpt-6-luna");
      expect(req.questions).toHaveLength(3);
      expect(req.questions.every((q) => q.type === "predicate")).toBe(true);
      return Promise.resolve(
        makeDecisionResult([
          { type: "predicate", name: "candidate_0", probability: 0.94 },
          { type: "predicate", name: "candidate_1", probability: 0.65 },
          { type: "predicate", name: "candidate_2", probability: 0.21 },
        ]),
      );
    });
    const candidates: VariantCandidateInput[] = [
      {
        candidateKey: "knaben:1",
        title: "The.Office.US.S01.Peacock.Superfan.1080p",
        providerId: "knaben",
      },
      {
        candidateKey: "knaben:2",
        title: "The.Office.US.S01.Extended.Superfan.Cut.1080p",
        providerId: "knaben",
      },
      {
        candidateKey: "knaben:3",
        title: "The.Office.US.S01.1080p.BluRay.x265",
        providerId: "knaben",
      },
    ];

    const first = await evaluateVariantCandidates({
      db,
      decisionClient: { decide },
      kind: "series",
      tmdbId: 2316,
      title: "The Office",
      year: 2005,
      variant: "Peacock Superfan episodes",
      candidates,
    });
    expect(first.llmCalls).toBe(1);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(3);
    expect(first.decisions).toEqual([
      {
        candidateKey: "knaben:1",
        matched: true,
        confidence: 0.94,
        cached: false,
        evaluated: true,
        model: "gpt-6-luna",
      },
      {
        candidateKey: "knaben:2",
        matched: true,
        confidence: 0.65,
        cached: false,
        evaluated: true,
        model: "gpt-6-luna",
      },
      {
        candidateKey: "knaben:3",
        matched: false,
        confidence: 0.21,
        cached: false,
        evaluated: true,
        model: "gpt-6-luna",
      },
    ]);

    // Second call with equivalent variant casing/spacing hits cache with 0 LLM calls!
    const second = await evaluateVariantCandidates({
      db,
      decisionClient: { decide },
      kind: "series",
      tmdbId: 2316,
      title: "The Office",
      year: 2005,
      variant: "  peacock   superfan   episodes ",
      candidates,
    });
    expect(second.llmCalls).toBe(0);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(second.decisions.every((decision) => decision.cached)).toBe(true);
    expect(second.decisions.map((decision) => decision.matched)).toEqual([
      true,
      true,
      false,
    ]);
  });

  test("chunks large batches at 400 predicate questions per decision call", async () => {
    const { db } = createInMemoryDecisionDb();
    const seenBatchSizes: number[] = [];
    const decide = vi.fn<VariantDecisionClient["decide"]>(
      (req: DecisionRequest) => {
        seenBatchSizes.push(req.questions.length);
        return Promise.resolve(
          makeDecisionResult(
            req.questions.map((question) => ({
              type: "predicate" as const,
              name: question.name ?? null,
              probability: 0.9,
            })),
          ),
        );
      },
    );
    const total = VARIANT_DECISION_BATCH_SIZE + 5;
    const candidates = Array.from({ length: total }, (_, index) => ({
      candidateKey: `knaben:${String(index)}`,
      title: `Film.2024.IMAX.Release.${String(index)}`,
    }));

    const result = await evaluateVariantCandidates({
      db,
      decisionClient: { decide },
      kind: "movie",
      tmdbId: 999,
      title: "Film",
      year: 2024,
      variant: "IMAX",
      candidates,
    });

    expect(result.llmCalls).toBe(2);
    expect(seenBatchSizes).toEqual([VARIANT_DECISION_BATCH_SIZE, 5]);
    expect(result.decisions).toHaveLength(total);
  });

  test("createMediaVariantDecisionClient returns null when unconfigured and a client with gateway creds", () => {
    expect(createMediaVariantDecisionClient({})).toBeNull();
    const client = createMediaVariantDecisionClient({
      LLM_GATEWAY_URL: "http://llm-gateway.internal:8080",
      LLM_GATEWAY_API_KEY: "test-gateway-key",
      LLM_GATEWAY_CALLER: "media",
    });
    expect(client).not.toBeNull();
    expect(typeof client?.decide).toBe("function");
  });
});
