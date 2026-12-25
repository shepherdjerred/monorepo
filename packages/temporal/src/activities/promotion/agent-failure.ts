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
import {
  nameFailureReport,
  type ReportingBrowser,
} from "./access/failure-report.ts";
import { PromotionSignInError } from "./discord-session.ts";
import { recordPromotionDiagnostic } from "./publication/diagnostic.ts";

export function promotionErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cancelled(): boolean {
  return Context.current().cancellationSignal.aborted;
}

export async function failPromotionAgent(input: {
  error: unknown;
  browser?: ReportingBrowser | undefined;
  workload?: OpenAiWorkload;
  health: Omit<Parameters<typeof recordPromotionExecutionHealth>[0], "outcome">;
  diagnostic: Omit<
    Parameters<typeof recordPromotionDiagnostic>[0],
    "diagnostic"
  > & { diagnostic: Record<string, unknown> };
}): Promise<never> {
  const budget = providerBudgetFailure(input.error);
  const deferred =
    input.error instanceof AgentTurnExecutionError &&
    input.error.possiblyAppliedEffects
      ? undefined
      : budget;
  // A spent AI budget or a stopped worker says nothing about the page.
  if (budget === undefined && !cancelled())
    await nameFailureReport(
      input.browser,
      input.error,
      input.diagnostic.tokens,
    );
  await recordPromotionExecutionHealth({
    ...input.health,
    outcome: deferred === undefined && !cancelled() ? "failure" : "skip",
    ...(input.error instanceof PromotionSignInError
      ? { signInReason: input.error.reason }
      : {}),
  });
  try {
    await recordPromotionDiagnostic({
      ...input.diagnostic,
      diagnostic: {
        error: promotionErrorDetail(input.error),
        ...input.diagnostic.diagnostic,
      },
    });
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
