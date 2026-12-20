import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const BootstrapSchema = z.object({
  LLM_GATEWAY_URL: z.url(),
  LLM_GATEWAY_BATCH_RECONCILE_TOKEN: z.string().trim().min(1),
});

const ReconciliationSchema = z.object({
  completed: z.number().int().nonnegative(),
  in_progress: z.number().int().nonnegative(),
  failed: z.array(z.uuid()),
  unresolved_submissions: z.number().int().nonnegative(),
});

async function reconcileAnthropicBatches() {
  const bootstrap = BootstrapSchema.safeParse(Bun.env);
  if (!bootstrap.success) {
    throw ApplicationFailure.nonRetryable(
      "The LLM gateway reconciliation endpoint or credential is missing",
      "AnthropicBatchReconciliationConfiguration",
    );
  }
  const endpoint = new URL(
    "/internal/v1/anthropic-batches/reconcile",
    bootstrap.data.LLM_GATEWAY_URL,
  );
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${bootstrap.data.LLM_GATEWAY_BATCH_RECONCILE_TOKEN}`,
    },
    signal: AbortSignal.any([
      Context.current().cancellationSignal,
      AbortSignal.timeout(8 * 60_000),
    ]),
  });
  if (!response.ok) {
    const message = `Anthropic batch reconciliation returned HTTP ${String(response.status)}`;
    if (response.status === 401 || response.status === 403) {
      throw ApplicationFailure.nonRetryable(
        message,
        "AnthropicBatchReconciliationAuthorization",
      );
    }
    throw new Error(message);
  }
  return ReconciliationSchema.parse(await response.json());
}

export const anthropicBatchReconciliationActivities = {
  reconcileAnthropicBatches,
};

export type AnthropicBatchReconciliationActivities =
  typeof anthropicBatchReconciliationActivities;
