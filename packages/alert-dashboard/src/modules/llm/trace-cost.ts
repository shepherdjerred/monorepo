import { formatUsd } from "./presentation.ts";
import type { TraceArchiveRow } from "./schema.ts";

type TracePricing = Pick<
  TraceArchiveRow,
  "cost_usd" | "cost_basis" | "input_tokens" | "output_tokens"
>;

export function hasUnpricedLegacyUsage(
  costUsd: number,
  inputTokens: number,
  outputTokens: number,
): boolean {
  return costUsd === 0 && (inputTokens > 0 || outputTokens > 0);
}

export function recordedTraceCostUsd(trace: TracePricing): number | null {
  if (trace.cost_basis === "unknown") return null;
  if (
    trace.cost_basis == null &&
    hasUnpricedLegacyUsage(
      trace.cost_usd,
      trace.input_tokens,
      trace.output_tokens,
    )
  ) {
    return null;
  }
  return trace.cost_usd;
}

export function formatTraceCost(
  trace: TracePricing & Pick<TraceArchiveRow, "billing_mode">,
): string {
  if (trace.cost_basis === "not_applicable") return "No charge";
  const cost = recordedTraceCostUsd(trace);
  const equivalent =
    trace.billing_mode === "subscription" ||
    trace.cost_basis === "api_equivalent";
  if (cost === null) {
    return equivalent ? "API equivalent unavailable" : "API cost unavailable";
  }
  const amount = formatRecordedUsd(cost);

  if (trace.cost_basis === "api_equivalent") return `${amount} est. API equiv.`;
  return `${amount} ${equivalent ? "API equiv." : "API cost"}`;
}

export function formatRecordedUsd(cost: number): string {
  return cost > 0 && cost < 0.0001 ? "<$0.0001" : formatUsd(cost);
}

export function traceCostHint(
  trace: Pick<TraceArchiveRow, "cost_basis_model" | "session_id">,
): string {
  if (trace.cost_basis_model != null)
    return `Pricing model ${trace.cost_basis_model}`;
  return trace.session_id === null
    ? "No session"
    : `Session ${trace.session_id}`;
}
