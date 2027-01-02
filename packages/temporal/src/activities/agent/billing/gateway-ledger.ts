import { ApplicationFailure } from "@temporalio/common";
import { Gauge } from "prom-client";
import { register } from "#observability/metrics.ts";
import { z } from "zod";
import type { BilledDailyCost } from "#shared/llm-billing/shared.ts";

const BillingBootstrapSchema = z.object({
  LLM_GATEWAY_URL: z.url(),
  LLM_GATEWAY_BILLING_INGEST_TOKEN: z.string().trim().min(1),
});

async function gatewayBillingRequest(
  path:
    | "/internal/v1/billing/reconcile"
    | "/internal/v1/billing/balance-snapshots",
  signal: AbortSignal,
  body?: unknown,
): Promise<Response> {
  const bootstrap = BillingBootstrapSchema.safeParse(Bun.env);
  if (!bootstrap.success) {
    throw ApplicationFailure.nonRetryable(
      "The LLM gateway billing endpoint or ingestion credential is missing",
      "LlmBillingIngestConfiguration",
    );
  }
  const endpoint = new URL(path, bootstrap.data.LLM_GATEWAY_URL);
  const response = await fetch(endpoint, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${bootstrap.data.LLM_GATEWAY_BILLING_INGEST_TOKEN}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) {
    const message = `Gateway ${path} failed (HTTP ${String(response.status)})`;
    if (
      response.status === 400 ||
      response.status === 401 ||
      response.status === 403
    ) {
      throw ApplicationFailure.nonRetryable(
        message,
        "LlmBillingIngestRejected",
      );
    }
    throw new Error(message);
  }
  return response;
}

export async function ingestBilling(
  provider: "openai" | "anthropic" | "google",
  rows: readonly BilledDailyCost[],
  signal: AbortSignal,
): Promise<void> {
  for (let index = 0; index < rows.length; index += 500) {
    const response = await gatewayBillingRequest(
      "/internal/v1/billing/reconcile",
      signal,
      {
        provider,
        rows: rows.slice(index, index + 500),
      },
    );
    const { signals } = BillingReply.parse(await response.json());
    for (const row of signals ?? []) {
      if (row.provider !== provider) continue;
      for (const reason of reasons) {
        creditWarning.set({ provider, reason }, Number(row[reason]));
      }
    }
  }
}

const reasons = [
  "at_risk",
  "using_purchased",
  "stale",
  "needs_observation",
] as const;
const BillingReply = z.object({
  written: z.number(),
  signals: z
    .array(
      z.object({
        provider: z.enum(["openai", "anthropic"]),
        at_risk: z.boolean(),
        using_purchased: z.boolean(),
        stale: z.boolean(),
        needs_observation: z.boolean(),
      }),
    )
    .optional(),
});
const creditWarning = new Gauge({
  name: "llm_subscription_credit_warning",
  help: "Subscription credit forecast or balance observation needs attention",
  labelNames: ["provider", "reason"],
  registers: [register],
});

const BalanceRowsSchema = z.array(
  z.object({
    provider: z.string(),
    account_id: z.string(),
    observed_at: z.iso.datetime({ offset: true }),
    difference_usd: z.number().nullable(),
  }),
);

export async function reviewBalances(signal: AbortSignal) {
  const reply = await gatewayBillingRequest(
    "/internal/v1/billing/balance-snapshots",
    signal,
  );
  const latest = new Map<string, z.infer<typeof BalanceRowsSchema>[number]>();
  for (const row of BalanceRowsSchema.parse(await reply.json())) {
    const key = JSON.stringify([row.provider, row.account_id]);
    const previous = latest.get(key);
    if (
      previous === undefined ||
      Date.parse(row.observed_at) > Date.parse(previous.observed_at)
    ) {
      latest.set(key, row);
    }
  }
  const differences = [...latest.values()].map((row) => row.difference_usd);
  const comparable = differences.filter((value) => value !== null);
  return {
    comparable: comparable.length,
    discrepant: comparable.filter((value) => Math.round(value * 100) !== 0)
      .length,
    unknown: differences.length - comparable.length,
  };
}
