/**
 * `LlmCategorizerPort` on the LLM gateway.
 *
 * Each transaction gets one cheap pass. A result that is unsure, large, or
 * gives an untyped transaction a transfer or income category gets a second
 * pass on a stronger model, after a web search for the merchant if unsure.
 *
 * The Transfer Guard stays in `../categorizer.ts`: this adapter returns a
 * cross-type answer as it is, so that the pipeline blocks it and says why.
 */

import {
  createLlmRuntime,
  type LlmRuntimeOptions,
} from "@shepherdjerred/llm-runtime";
import { absCents } from "@shepherdjerred/finance/engine/money.ts";
import { DEFAULT_AUTO_APPROVE_THRESHOLD } from "@shepherdjerred/finance/enrichment/categorizer.ts";
import {
  buildCategoryLookup,
  type CategoryLookup,
  checkProposedCategoryGuard,
  resolveCurrentCategoryType,
  resolveCurrentPurpose,
} from "@shepherdjerred/finance/enrichment/categorizer-helpers.ts";
import type {
  CategoryOption,
  LlmCategorizerInput,
  LlmCategorizerOutput,
  LlmCategorizerPort,
} from "@shepherdjerred/finance/enrichment/types.ts";
import {
  LlmCategorizerError,
  type LlmCategorizerFailureKind,
  toCategorizerError,
} from "./errors.ts";
import {
  createModelCalls,
  type ModelAnswer,
  type ModelCalls,
} from "./model-calls.ts";
import {
  buildClassifyPrompt,
  buildSystemPrompt,
  buildVerifyPrompt,
  researchQuery,
} from "./prompt.ts";
import {
  createLimiter,
  type LlmCategorizerLimits,
  type ModelSpend,
  RunSpend,
} from "./run-limits.ts";

const UNCATEGORIZED = "uncategorized";
/** Confidence cap when two answers for the same thing disagree. */
const DISAGREEMENT_CONFIDENCE = 0.5;
const MAX_REASONING_CHARS = 300;
/** Failures in a row that end the run, so an outage is not retried per row. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** Every later call in the run would fail the same way. */
const RUN_ENDING_KINDS: ReadonlySet<LlmCategorizerFailureKind> = new Set([
  "access_denied",
  "budget_exceeded",
  "run_limit",
]);

export type LlmCategorizerFailure = {
  readonly transactionId: string;
  readonly kind: LlmCategorizerFailureKind;
  readonly message: string;
  /** The fault may lie with this transaction, not with the run. */
  readonly isOwn: boolean;
};

export type LlmCategorizerRunSummary = {
  readonly calls: number;
  readonly costUsd: number;
  /** The run gave up, so another one now would fail the same way. */
  readonly stopped: boolean;
  readonly failures: readonly LlmCategorizerFailure[];
  /** Transactions there was no time to start on; the next batch may. */
  readonly notStarted: readonly string[];
};

export type LlmCategorizerRun = LlmCategorizerPort & {
  /** What the run spent, and why each null result has no category. */
  readonly summary: () => LlmCategorizerRunSummary;
};

export type LlmCategorizerRunOptions = {
  readonly credentials: LlmRuntimeOptions["credentials"];
  readonly limits: LlmCategorizerLimits;
  /** What earlier batches of the same run used. */
  readonly spent?: ModelSpend | undefined;
  /** Pass the pipeline's `autoApproveThreshold` if it is not the default. */
  readonly autoApproveThreshold?: number | undefined;
  readonly metricsRegister?: LlmRuntimeOptions["metricsRegister"];
  /** Replaces the network in tests. */
  readonly fetch?: LlmRuntimeOptions["fetch"];
  readonly now?: (() => number) | undefined;
};

type Decision = {
  readonly input: LlmCategorizerInput;
  readonly lookup: CategoryLookup;
  readonly currentType: ReturnType<typeof resolveCurrentCategoryType>;
};

function toDecision(input: LlmCategorizerInput): Decision {
  const lookup = buildCategoryLookup(input.candidateCategories);
  return {
    input,
    lookup,
    currentType: resolveCurrentCategoryType(input.transaction, lookup),
  };
}

/** Money that left with no known type cannot have been income. */
function offeredCategories({ input, currentType }: Decision): CategoryOption[] {
  const outflow = input.transaction.amountCents < 0n;
  return input.candidateCategories.filter(
    (category) =>
      category.name.toLowerCase() !== UNCATEGORIZED &&
      !(currentType === null && outflow && category.type === "income"),
  );
}

function needsSecondPass(
  decision: Decision,
  first: ModelAnswer,
  settings: { readonly threshold: number; readonly largeAmountCents: number },
): boolean {
  const { input, lookup, currentType } = decision;
  const guard = checkProposedCategoryGuard({
    currentPurpose: resolveCurrentPurpose(input.transaction, lookup),
    proposedCategory: first.category,
    lookup,
    sourceRuleId: "tier3-llm-second-pass",
  });
  // The pipeline sends this one to review whatever a second pass says.
  if (!guard.allowed) return false;
  const proposedType = lookup.byNameLower.get(
    first.category.toLowerCase(),
  )?.type;
  return (
    first.confidence < settings.threshold ||
    absCents(input.transaction.amountCents) >=
      BigInt(settings.largeAmountCents) ||
    (currentType === null && proposedType !== "expense")
  );
}

function toOutput(answer: ModelAnswer): LlmCategorizerOutput {
  const merchant = answer.merchant?.trim() ?? "";
  return {
    category: answer.category,
    ...(merchant === "" ? {} : { merchant }),
    confidence: answer.confidence,
    reasoning: answer.reasoning.trim().slice(0, MAX_REASONING_CHARS),
  };
}

function lowered(answer: ModelAnswer, reason: string): ModelAnswer {
  return {
    ...answer,
    confidence: Math.min(answer.confidence, DISAGREEMENT_CONFIDENCE),
    reasoning: `${reason} ${answer.reasoning}`,
  };
}

/** Researches each merchant once per run. */
function createResearcher(calls: ModelCalls) {
  const byQuery = new Map<string, Promise<string>>();
  return async (input: LlmCategorizerInput): Promise<string | undefined> => {
    const query = researchQuery(input);
    if (query === undefined) return undefined;
    const known = byQuery.get(query);
    if (known !== undefined) return known;
    const pending = calls.research(query);
    byQuery.set(query, pending);
    try {
      return await pending;
    } catch (error: unknown) {
      byQuery.delete(query);
      throw error;
    }
  };
}

/** Flags a merchant that gets different categories on one account. */
function createConsistencyCheck() {
  const categoryByKey = new Map<string, string>();
  return (input: LlmCategorizerInput, answer: ModelAnswer): ModelAnswer => {
    // Items decide the category here, so two orders may differ.
    if ((input.receiptItems ?? []).length > 0) return answer;
    const { merchant, accountName } = input.transaction;
    const key = JSON.stringify([merchant.toLowerCase(), accountName]);
    const earlier = categoryByKey.get(key);
    if (earlier === undefined) {
      categoryByKey.set(key, answer.category);
      return answer;
    }
    return earlier === answer.category
      ? answer
      : lowered(answer, `The same merchant was also sorted as ${earlier}.`);
  };
}

/**
 * Starts one categorization run. Limits, merchant research and the consistency
 * check all belong to the run, so create a new one for every pipeline run.
 */
export function createLlmCategorizerRun(
  options: LlmCategorizerRunOptions,
): LlmCategorizerRun {
  const { limits } = options;
  if (options.credentials.gateway === undefined) {
    throw new LlmCategorizerError(
      "access_denied",
      "The model categorizer needs LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY",
    );
  }
  const runtime = createLlmRuntime({
    credentials: options.credentials,
    service: "finance",
    appName: "Finance",
    metricsRegister: options.metricsRegister,
    fetch: options.fetch,
  });
  const now = options.now ?? Date.now;
  const stopStartingAt = now() + limits.startWindowMs;
  const batchEnd = AbortSignal.timeout(limits.batchTimeoutMs);
  const spend = new RunSpend(limits, options.spent);
  const calls = createModelCalls(runtime, spend, () =>
    AbortSignal.any([batchEnd, AbortSignal.timeout(limits.callTimeoutMs)]),
  );
  const research = createResearcher(calls);
  const checkConsistency = createConsistencyCheck();
  const limiter = createLimiter(limits.maxConcurrency);
  const settings = {
    threshold: options.autoApproveThreshold ?? DEFAULT_AUTO_APPROVE_THRESHOLD,
    largeAmountCents: limits.largeAmountCents,
  };
  const failures: LlmCategorizerFailure[] = [];
  const notStarted: string[] = [];
  let consecutiveFailures = 0;
  let stoppedBy: LlmCategorizerError | undefined;

  async function decide(input: LlmCategorizerInput): Promise<ModelAnswer> {
    const decision = toDecision(input);
    const categories = offeredCategories(decision);
    if (categories.length === 0) {
      throw new Error("The model categorizer was given no categories");
    }
    const categoryNames = [...new Set(categories.map(({ name }) => name))];
    const prompt = buildClassifyPrompt(input, categories);
    const first = await calls.classify({
      system: buildSystemPrompt(input.hintsText, "classify"),
      prompt,
      categoryNames,
    });
    if (!needsSecondPass(decision, first, settings)) return first;

    const evidence =
      first.confidence < settings.threshold ? await research(input) : undefined;
    const second = await calls.verify({
      system: buildSystemPrompt(input.hintsText, "verify"),
      prompt: buildVerifyPrompt(prompt, first, evidence),
      categoryNames,
    });
    return second.category === first.category
      ? second
      : lowered(second, `A first check suggested ${first.category}.`);
  }

  function fail(transactionId: string, failure: LlmCategorizerError): null {
    // A batch out of time says nothing about the gateway.
    if (failure.kind === "gateway_unavailable" && !batchEnd.aborted) {
      consecutiveFailures += 1;
    }
    if (
      RUN_ENDING_KINDS.has(failure.kind) ||
      consecutiveFailures >= MAX_CONSECUTIVE_FAILURES
    ) {
      stoppedBy ??= failure;
    }
    if (failure.kind === "access_denied") throw failure;
    failures.push({
      transactionId,
      kind: failure.kind,
      message: failure.message,
      isOwn: !RUN_ENDING_KINDS.has(failure.kind),
    });
    return null;
  }

  function skip(transactionId: string, reason: LlmCategorizerError): null {
    if (reason.kind === "access_denied") throw reason;
    failures.push({
      transactionId,
      kind: reason.kind,
      message: `Not attempted, because the run stopped: ${reason.message}`,
      isOwn: false,
    });
    return null;
  }

  return {
    categorize: (input) =>
      limiter(async () => {
        const { id } = input.transaction;
        if (stoppedBy !== undefined) return skip(id, stoppedBy);
        if (now() >= stopStartingAt) {
          notStarted.push(id);
          return null;
        }
        try {
          const answer = await decide(input);
          consecutiveFailures = 0;
          return toOutput(checkConsistency(input, answer));
        } catch (error: unknown) {
          const failure = toCategorizerError(error);
          if (failure === undefined) throw error;
          return fail(id, failure);
        }
      }),
    summary: () => ({
      calls: spend.calls,
      costUsd: spend.costUsd,
      stopped: stoppedBy !== undefined,
      failures: [...failures],
      notStarted: [...notStarted],
    }),
  };
}
