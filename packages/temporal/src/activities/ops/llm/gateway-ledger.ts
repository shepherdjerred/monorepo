import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { Counter } from "prom-client";
import { z } from "zod";
import { register } from "#observability/metrics.ts";

const BootstrapSchema = z.object({
  LLM_GATEWAY_URL: z.url(),
  LLM_GATEWAY_BATCH_RECONCILE_TOKEN: z.string().trim().min(1),
});

/**
 * POST to an internal LLM gateway route with the batch reconciliation token.
 * `failure` names the failure types, `<failure>Configuration` and
 * `<failure>Authorization`, that a retry cannot fix.
 */
async function postToLlmGateway(options: {
  readonly path: string;
  readonly failure: string;
  readonly timeoutMs: number;
  readonly body?: unknown;
}): Promise<unknown> {
  const bootstrap = BootstrapSchema.safeParse(Bun.env);
  if (!bootstrap.success) {
    throw ApplicationFailure.nonRetryable(
      "The LLM gateway endpoint or reconciliation credential is missing",
      `${options.failure}Configuration`,
    );
  }
  const response = await fetch(
    new URL(options.path, bootstrap.data.LLM_GATEWAY_URL),
    {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${bootstrap.data.LLM_GATEWAY_BATCH_RECONCILE_TOKEN}`,
        ...(options.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.any([
        Context.current().cancellationSignal,
        AbortSignal.timeout(options.timeoutMs),
      ]),
    },
  );
  if (!response.ok) {
    const message = `LLM gateway ${options.path} returned HTTP ${String(response.status)}`;
    if (response.status === 401 || response.status === 403) {
      throw ApplicationFailure.nonRetryable(
        message,
        `${options.failure}Authorization`,
      );
    }
    throw new Error(message);
  }
  return await response.json();
}

const ReconciliationSchema = z.object({
  started: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  failed: z.array(z.uuid()),
  unresolved_submissions: z.number().int().nonnegative(),
});

async function reconcileAnthropicBatches() {
  return ReconciliationSchema.parse(
    await postToLlmGateway({
      path: "/internal/v1/anthropic-batches/reconcile",
      failure: "AnthropicBatchReconciliation",
      timeoutMs: 20_000,
    }),
  );
}

const PositionSchema = z.object({
  created_at: z.string().min(1),
  id: z.uuid(),
});

export type LlmPriceBackfillPosition = z.infer<typeof PositionSchema>;

const PageSchema = z.object({
  dry_run: z.literal(false),
  scanned: z.number().int().nonnegative(),
  priced: z.number().int().nonnegative(),
  api_usd: z.number(),
  subscription_equivalent_usd: z.number(),
  next: PositionSchema.nullable(),
});

export type LlmPriceBackfillPage = z.infer<typeof PageSchema>;

/**
 * Price up to 1,000 recorded turns that have no price yet. The gateway never
 * changes a priced turn, so a retry of a page that was saved finds less to do.
 */
async function backfillLlmPricesPage(
  after: LlmPriceBackfillPosition | null,
): Promise<LlmPriceBackfillPage> {
  return PageSchema.parse(
    await postToLlmGateway({
      path: "/internal/v1/spend/backfill",
      failure: "LlmPriceBackfill",
      timeoutMs: 45_000,
      body: { dry_run: false, after },
    }),
  );
}

// Without labels, so that it starts at 0 and the first difference is an increase.
export const llmBudgetTotalsMismatches = new Counter({
  name: "llm_budget_totals_mismatches_total",
  help: "Daily LLM spend totals that did not equal their recorded turns, counted again by each check",
  registers: [register],
});

const TotalsCheckSchema = z.object({
  checked: z.number().int().nonnegative(),
  different: z.number().int().nonnegative(),
});

/**
 * Ask the gateway whether the daily totals that budgets read equal the recorded
 * turns, and count the ones that do not for the alert.
 */
async function checkLlmBudgetTotals(): Promise<
  z.infer<typeof TotalsCheckSchema>
> {
  const result = TotalsCheckSchema.parse(
    await postToLlmGateway({
      path: "/internal/v1/budgets/totals-check",
      failure: "LlmBudgetTotalsCheck",
      timeoutMs: 50_000,
    }),
  );
  llmBudgetTotalsMismatches.inc(result.different);
  return result;
}

export const llmLedgerActivities = {
  reconcileAnthropicBatches,
  backfillLlmPricesPage,
  checkLlmBudgetTotals,
};

export type LlmLedgerActivities = typeof llmLedgerActivities;
