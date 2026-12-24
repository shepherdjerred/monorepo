import { Context } from "@temporalio/activity";
import { jsonLog } from "#activities/agent/agent-task-runtime.ts";
import {
  AgentTurnExecutionError,
  deferredProviderBudget,
} from "#lib/agent-runner/errors.ts";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import { recordAiProviderBudgetDeferred } from "#observability/metrics-ai-budget.ts";
import type { OpenAiWorkload } from "#shared/agent/openai-workload-credentials.ts";
import { redactSecrets } from "#shared/redact.ts";
import { recordPromotionExecutionHealth } from "./control/execution-health.ts";
import { PromotionSignInError } from "./discord-session.ts";
import { recordPromotionDiagnostic } from "./publication/diagnostic.ts";

export function promotionErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function failPromotionAgent(input: {
  error: unknown;
  workload?: OpenAiWorkload;
  health: Omit<Parameters<typeof recordPromotionExecutionHealth>[0], "outcome">;
  diagnostic: Parameters<typeof recordPromotionDiagnostic>[0];
}): Promise<never> {
  const budget = providerBudgetFailure(input.error);
  const deferred =
    input.error instanceof AgentTurnExecutionError &&
    input.error.possiblyAppliedEffects
      ? undefined
      : budget;
  await recordPromotionExecutionHealth({
    ...input.health,
    outcome:
      deferred === undefined && !Context.current().cancellationSignal.aborted
        ? "failure"
        : "skip",
    ...(input.error instanceof PromotionSignInError
      ? { signInReason: input.error.reason }
      : {}),
  });
  try {
    await recordPromotionDiagnostic(input.diagnostic);
  } catch (error) {
    jsonLog("warning", "Promotion diagnostic could not be recorded", {
      occurrenceId: input.diagnostic.occurrenceId,
      detail: redactSecrets(
        promotionErrorDetail(error),
        input.diagnostic.tokens,
      ),
    });
  }
  if (deferred !== undefined) {
    recordAiProviderBudgetDeferred(
      input.workload ?? "storm-promotion",
      deferred.code,
    );
    throw deferredProviderBudget(deferred);
  }
  throw input.error;
}
