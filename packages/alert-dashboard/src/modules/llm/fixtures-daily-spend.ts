import { Temporal } from "@js-temporal/polyfill";

import type { DailySpendRow, TraceArchiveRow } from "./schema.ts";
import { recordedTraceCostUsd } from "./trace-cost.ts";

/**
 * The fixture gateway's `GET /admin/v1/spend/daily`: the seeded traces rolled
 * up by UTC day, provider, and billing mode over `[since, until)`.
 */
export function buildFixtureDailySpend(
  traces: readonly TraceArchiveRow[],
  since: Temporal.Instant,
  until: Temporal.Instant,
): DailySpendRow[] {
  const rows = new Map<string, DailySpendRow>();
  for (const trace of traces) {
    const startedAt = Temporal.Instant.from(trace.started_at);
    if (
      Temporal.Instant.compare(startedAt, since) < 0 ||
      Temporal.Instant.compare(startedAt, until) >= 0
    ) {
      continue;
    }
    const day = startedAt.toZonedDateTimeISO("UTC").toPlainDate().toString();
    const key = `${day} ${trace.provider} ${trace.billing_mode}`;
    const row = rows.get(key) ?? {
      day,
      provider: trace.provider,
      billing_mode: trace.billing_mode,
      cost_usd: 0,
      input_tokens: 0,
      output_tokens: 0,
      request_count: 0,
    };
    const cost = recordedTraceCostUsd(trace);
    rows.set(key, {
      ...row,
      cost_usd: row.cost_usd + (cost ?? 0),
      input_tokens: row.input_tokens + trace.input_tokens,
      output_tokens: row.output_tokens + trace.output_tokens,
      request_count: row.request_count + 1,
      unpriced_request_count:
        (row.unpriced_request_count ?? 0) + (cost === null ? 1 : 0),
    });
  }
  return [...rows.values()].toSorted(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      a.provider.localeCompare(b.provider) ||
      a.billing_mode.localeCompare(b.billing_mode),
  );
}
