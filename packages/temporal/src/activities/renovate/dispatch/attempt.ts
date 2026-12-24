import type { RenovateBundleResult } from "#activities/renovate/bundle.ts";
import { recordDisposition } from "#activities/renovate/dispatch-state.ts";
import type { DispatchRecord } from "#activities/renovate/store.ts";
import { recordFailure } from "./backoff.ts";

export function recordAttempt(
  record: DispatchRecord,
  result: RenovateBundleResult,
  now: number,
): void {
  const failed = result.dispositions.filter(
    ({ status }) => status === "failed" || status === "blocked",
  );
  for (const id of new Set(failed.map((disposition) => disposition.id)))
    recordFailure(record, id, now);
  for (const disposition of result.dispositions) {
    recordDisposition(
      record,
      disposition.id,
      {
        status: disposition.status === "reserved" ? "queued" : "blocked",
        reason: disposition.reason,
        ...(disposition.status === "oversized" ? { revisedEffort: "l" } : {}),
      },
      now,
    );
    // The same result as an earlier scan must still end the current one.
    const recorded = record.value.dispositions[disposition.id];
    if (recorded !== undefined)
      recorded.updatedAt = new Date(now).toISOString();
  }
  if (result.publication?.status !== "queued") return;
  for (const id of result.candidateIds)
    recordDisposition(
      record,
      id,
      { status: "queued", reason: result.publication.reason },
      now,
    );
}
