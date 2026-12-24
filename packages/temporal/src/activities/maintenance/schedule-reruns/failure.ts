import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  ChildWorkflowFailure,
  RetryState,
  TerminatedFailure,
  TimeoutFailure,
} from "@temporalio/common";

export type FailureVerdict =
  | "transient"
  | "operator_stopped"
  | "non_retryable"
  | "not_transient";

const MAX_CAUSES = 16;

/**
 * Bun reports a failed connection as a `TypeError`, the same type as a coding
 * mistake, so the errno that starts its message has to match too.
 */
const CONNECTION_FAILURE = /^(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT): /u;

function causeChain(failure: unknown): Error[] {
  const chain: Error[] = [];
  let current = failure;
  while (current instanceof Error && chain.length < MAX_CAUSES) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

function forbidsRetry(failure: Error): boolean {
  if (failure instanceof ApplicationFailure)
    return failure.nonRetryable === true;
  return (
    (failure instanceof ActivityFailure ||
      failure instanceof ChildWorkflowFailure) &&
    failure.retryState === RetryState.NON_RETRYABLE_FAILURE
  );
}

function isTransient(root: Error): boolean {
  if (root instanceof TimeoutFailure) return true;
  if (!(root instanceof ApplicationFailure)) return false;
  return (
    root.type === "TimeoutError" ||
    (root.type === "TypeError" && CONNECTION_FAILURE.test(root.message))
  );
}

/**
 * Classify the failure Temporal recorded for a closed run. Only a timeout or a
 * connection that failed at the root is transient. A plain `Error`, including
 * one that wraps an HTTP status or a quota message, is not.
 */
export function classifyRunFailure(failure: unknown): FailureVerdict {
  const chain = causeChain(failure);
  if (
    chain.some(
      (cause) =>
        cause instanceof CancelledFailure || cause instanceof TerminatedFailure,
    )
  )
    return "operator_stopped";
  if (chain.some((cause) => forbidsRetry(cause))) return "non_retryable";
  const root = chain.at(-1);
  return root !== undefined && isTransient(root)
    ? "transient"
    : "not_transient";
}
