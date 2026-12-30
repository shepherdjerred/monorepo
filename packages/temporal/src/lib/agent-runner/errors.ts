import { ApplicationFailure } from "@temporalio/common";
import type { ActivityInterceptorsFactory } from "@temporalio/worker";
import {
  gatewayBudgetExceededFrom,
  gatewayDenialFrom,
} from "@shepherdjerred/llm-runtime";
import {
  providerBudgetFailure,
  providerBudgetFromGateway,
  type ProviderBudgetExceeded,
} from "./provider-budget.ts";

/**
 * Whether an error message names an authentication, credit, or quota problem.
 * These are terminal for a single agent turn: a Temporal retry would bill the
 * same failing credential again, so callers classify them as non-retryable.
 * Moved verbatim from the two runners this module replaces.
 */
export function isAuthOrQuotaFailure(error: unknown): boolean {
  if (providerBudgetFailure(error) !== undefined) return true;
  if (gatewayDenialFrom(error) !== undefined) return true;
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return [
    "401 unauthorized",
    "missing bearer",
    "authentication",
    "invalid_api_key",
    "invalid api key",
    "insufficient_quota",
    "usage limit",
    "weekly limit",
    "credits required",
  ].some((needle) => normalized.includes(needle));
}

export function deferredProviderBudget(
  error: ProviderBudgetExceeded,
): ApplicationFailure {
  return ApplicationFailure.nonRetryable(
    error.message,
    "ProviderBudgetDeferred",
  );
}

export function deferredProviderBudgetReason(
  error: unknown,
): string | undefined {
  return error instanceof ApplicationFailure &&
    error.type === "ProviderBudgetDeferred"
    ? error.message
    : undefined;
}

/**
 * The unified execution error thrown when a Codex agent turn fails. It carries
 * the classification flags each call site needs to decide retryability:
 * whether the model already started generating (billed), whether a tool may
 * already have applied an effect, and whether the failure was auth/quota.
 */
export class AgentTurnExecutionError extends Error {
  readonly provider: string;
  readonly generationStarted: boolean;
  readonly possiblyAppliedEffects: boolean;
  readonly authOrQuotaFailure: boolean;

  constructor(
    message: string,
    input: {
      provider: string;
      generationStarted: boolean;
      possiblyAppliedEffects: boolean;
      authOrQuotaFailure: boolean;
      cause?: unknown;
    },
  ) {
    super(
      message,
      input.cause === undefined ? undefined : { cause: input.cause },
    );
    this.name = "AgentTurnExecutionError";
    this.provider = input.provider;
    this.generationStarted = input.generationStarted;
    this.possiblyAppliedEffects = input.possiblyAppliedEffects;
    this.authOrQuotaFailure = input.authOrQuotaFailure;
  }
}

/**
 * Build an {@link AgentTurnExecutionError} from a caught cause, formatting the
 * message with a domain-specific prefix so each call site keeps its exact
 * diagnostic wording, and deriving `authOrQuotaFailure` from the cause.
 */
export function agentTurnExecutionError(input: {
  provider: string;
  cause: unknown;
  generationStarted: boolean;
  possiblyAppliedEffects: boolean;
  messagePrefix: string;
}): AgentTurnExecutionError {
  const cause =
    gatewayDenialFrom(input.cause) ??
    gatewayBudgetExceededFrom(input.cause) ??
    input.cause;
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new AgentTurnExecutionError(`${input.messagePrefix}: ${detail}`, {
    provider: input.provider,
    generationStarted: input.generationStarted,
    possiblyAppliedEffects: input.possiblyAppliedEffects,
    authOrQuotaFailure: isAuthOrQuotaFailure(input.cause),
    cause,
  });
}

/**
 * Turn a generation-started failure into a non-retryable Temporal
 * `ApplicationFailure`. Each domain passes its own `failureTypePrefix` so the
 * emitted `type` keeps that domain's exact typed-failure names —
 * `${prefix}PossiblyAppliedFailure` when a tool may have applied an effect,
 * `${prefix}BilledGenerationFailure` otherwise.
 */
export function nonRetryableGenerationFailure(
  error: AgentTurnExecutionError,
  failureTypePrefix: string,
): ApplicationFailure {
  return ApplicationFailure.create({
    message: error.message,
    cause: error,
    nonRetryable: true,
    type: error.possiblyAppliedEffects
      ? `${failureTypePrefix}PossiblyAppliedFailure`
      : `${failureTypePrefix}BilledGenerationFailure`,
  });
}

const GATEWAY_DENIAL_FAILURE_TYPE = "LlmGatewayModelDenied";

/**
 * A model that the workload's key does not allow fails the same way every
 * time, so end the Activity instead of retrying it, and lead with the message
 * that names the workload and the model.
 */
export async function failOnGatewayDenial(
  operation: () => Promise<unknown>,
): Promise<unknown> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (error instanceof ApplicationFailure && error.nonRetryable === true) {
      throw error;
    }
    const denial = gatewayDenialFrom(error);
    if (denial !== undefined) {
      throw ApplicationFailure.create({
        message: denial.message,
        type: GATEWAY_DENIAL_FAILURE_TYPE,
        nonRetryable: true,
      });
    }
    const budget = gatewayBudgetExceededFrom(error);
    if (budget !== undefined) {
      throw deferredProviderBudget(providerBudgetFromGateway(budget));
    }
    throw error;
  }
}

export const gatewayDenialInterceptor: ActivityInterceptorsFactory = () => ({
  inbound: {
    execute: async (input, next) =>
      await failOnGatewayDenial(() => next(input)),
  },
});
