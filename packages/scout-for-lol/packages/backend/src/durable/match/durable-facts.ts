import { z } from "zod";
import {
  scoutDurableDualwriteFailuresTotal,
  scoutDurableDualwriteRecordsTotal,
} from "#src/metrics/durable.ts";

/**
 * Closed vocabulary and metric helpers for fail-open durable receipt writes
 * (`report-lake/durable-receipts.ts` and `report-lake/receipted-archive.ts`).
 */
export const DURABLE_WRITE_KINDS = ["raw-archive", "lake-staging"] as const;

export type DurableWriteKind = (typeof DURABLE_WRITE_KINDS)[number];

/**
 * The answers the durable repositories give. Parsed rather than trusted so a
 * repository that grows a new outcome fails loudly instead of quietly widening
 * a Prometheus label.
 */
export type DurableWriteOutcome = z.infer<typeof DurableWriteOutcomeSchema>;
export const DurableWriteOutcomeSchema = z.enum([
  "applied",
  "already-applied",
  "adopted",
  "conflict",
]);

/** Count one thrown durable write. */
export function countDurableWriteFailure(kind: DurableWriteKind): void {
  scoutDurableDualwriteFailuresTotal.inc({ write_kind: kind });
}

/**
 * Count one completed durable write by the repository's own answer, which is
 * parsed here so no producer can widen the `outcome` label.
 */
export function countDurableWrite(
  kind: DurableWriteKind,
  outcome: string,
): DurableWriteOutcome {
  const parsed = DurableWriteOutcomeSchema.parse(outcome);
  scoutDurableDualwriteRecordsTotal.inc({ write_kind: kind, outcome: parsed });
  return parsed;
}
