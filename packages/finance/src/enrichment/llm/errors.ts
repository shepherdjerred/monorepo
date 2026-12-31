/**
 * Typed failures of the model categorizer. A failure is never turned into a
 * category: `categorize` returns null and records it, or throws when every
 * later call would fail the same way for a reason only an operator can fix.
 */

import {
  GatewayBudgetExceededError,
  gatewayBudgetExceededFrom,
  gatewayDenialFrom,
  StructuredOutputExhaustionError,
  StructuredOutputTransportError,
} from "@shepherdjerred/llm-runtime";
import { APICallError, RetryError } from "ai";

export type LlmCategorizerFailureKind =
  /** Network error, timeout, rate limit or 5xx. A later run may succeed. */
  | "gateway_unavailable"
  /** A gateway budget reached its hard limit. */
  | "budget_exceeded"
  /** This run used its own call or cost limit. */
  | "run_limit"
  /** The model never gave a valid answer, such as an unknown category. */
  | "invalid_answer"
  /** The provider refused this one request. */
  | "request_rejected"
  /** The key is wrong or may not use the model. Always thrown. */
  | "access_denied";

export class LlmCategorizerError extends Error {
  constructor(
    readonly kind: LlmCategorizerFailureKind,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "LlmCategorizerError";
  }
}

const ACCESS_STATUSES = new Set([401, 403, 404]);

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function lastApiError(error: unknown): APICallError | undefined {
  if (APICallError.isInstance(error)) return error;
  if (!RetryError.isInstance(error)) return undefined;
  return error.errors.findLast((item) => APICallError.isInstance(item));
}

function isTransientStatus(status: number | undefined): boolean {
  return (
    status === undefined || status === 408 || status === 429 || status >= 500
  );
}

function kindForApiError(error: APICallError): LlmCategorizerFailureKind {
  const status = error.statusCode;
  if (isTransientStatus(status)) return "gateway_unavailable";
  return status !== undefined && ACCESS_STATUSES.has(status)
    ? "access_denied"
    : "request_rejected";
}

/** The typed failure for a model call error, or undefined for a bug of ours. */
export function toCategorizerError(
  error: unknown,
): LlmCategorizerError | undefined {
  if (error instanceof LlmCategorizerError) return error;
  const budget = gatewayBudgetExceededFrom(error);
  if (budget instanceof GatewayBudgetExceededError) {
    return new LlmCategorizerError("budget_exceeded", budget.message, {
      cause: error,
    });
  }
  const denial = gatewayDenialFrom(error);
  if (denial !== undefined) {
    return new LlmCategorizerError("access_denied", denial.message, {
      cause: error,
    });
  }
  if (error instanceof StructuredOutputExhaustionError) {
    return new LlmCategorizerError(
      "invalid_answer",
      "The model gave no valid answer",
      { cause: error },
    );
  }
  const source =
    error instanceof StructuredOutputTransportError ? error.cause : error;
  if (isTimeout(source)) {
    return new LlmCategorizerError(
      "gateway_unavailable",
      "The model call timed out",
      { cause: error },
    );
  }
  const apiError = lastApiError(source);
  return apiError === undefined
    ? undefined
    : new LlmCategorizerError(kindForApiError(apiError), apiError.message, {
        cause: error,
      });
}
