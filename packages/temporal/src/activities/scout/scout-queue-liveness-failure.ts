import { AISDKError } from "ai";
import { StructuredOutputUsageError } from "@shepherdjerred/llm-runtime";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import { recordAiProviderBudgetDeferred } from "#observability/metrics-ai-budget.ts";

export const MAX_RATIONALE_CHARS = 600;

export function unresolvedQueueCheck(
  findingId: string,
  queue: string,
  rationale: string,
  errorClass: string,
) {
  return {
    findingId,
    queue,
    status: "unknown" as const,
    rationale,
    sources: [],
    errorClass,
  };
}

/** Boundary failures keep the warning active. Internal errors fail the Activity. */
export function queueLivenessFailure(
  findingId: string,
  queue: string,
  error: unknown,
) {
  const budget = providerBudgetFailure(error);
  if (budget !== undefined) {
    recordAiProviderBudgetDeferred("scout-queue-windows", budget.code);
    return unresolvedQueueCheck(
      findingId,
      queue,
      `Liveness check deferred: ${budget.message}`,
      "provider-budget",
    );
  }
  if (
    !AISDKError.isInstance(error) &&
    !(error instanceof StructuredOutputUsageError) &&
    !(error instanceof Error && error.name === "TimeoutError")
  )
    throw error;
  const message = error.message;
  console.warn(
    `scout queue liveness check for ${queue} failed (${error.name}): ${message}`,
  );
  return unresolvedQueueCheck(
    findingId,
    queue,
    `Liveness check failed: ${message}`.slice(0, MAX_RATIONALE_CHARS),
    error.name,
  );
}
