import type { Client } from "@temporalio/client";
import { scheduleOrphans } from "#observability/metrics.ts";
import {
  ScoutScheduleOwnershipMemoSchema,
  scoutReportScheduleId,
} from "@scout-for-lol/temporal";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";

// Gauge value written when `scheduleClient.list()` itself fails. Distinct from
// 0 ("detection ran cleanly, found no orphans") so a monitoring rule can tell a
// healthy empty result apart from a detection outage — without it, a failed
// list leaves the gauge at its 0 initial value and the `> 0` orphan alert can
// never fire. Alert separately on `temporal_schedule_orphans < 0`.
export const ORPHAN_DETECTION_FAILED = -1;

export function isOwnedScoutReportSchedule(
  scheduleId: string,
  memo: Record<string, unknown> | undefined,
  namespace: TemporalNamespace,
): boolean {
  const parsed = ScoutScheduleOwnershipMemoSchema.safeParse(memo);
  return (
    parsed.success &&
    namespace === parsed.data.stage &&
    scheduleId ===
      scoutReportScheduleId(parsed.data.stage, parsed.data.reportId)
  );
}

// A live schedule is an orphan when it is neither declared in SCHEDULES, nor in
// the DELETED_SCHEDULE_IDS allow-list, nor an owned Scout report schedule — i.e.
// a renamed/removed schedule that was never added to the delete list and keeps
// firing. The declared/deleted id sets are passed in (rather than imported from
// register-schedules) to keep this module free of a circular import.
export function isOrphanSchedule(input: {
  scheduleId: string;
  memo: Record<string, unknown> | undefined;
  namespace: TemporalNamespace;
  declaredIds: ReadonlySet<string>;
  deletedIds: ReadonlySet<string>;
}): boolean {
  if (input.declaredIds.has(input.scheduleId)) return false;
  if (input.deletedIds.has(input.scheduleId)) return false;
  if (
    isOwnedScoutReportSchedule(input.scheduleId, input.memo, input.namespace)
  ) {
    return false;
  }
  return true;
}

// Best-effort drift audit on startup: list live schedules and surface any orphan
// via a warning + the `temporal_schedule_orphans` gauge (alert on > 0). This is
// non-destructive — auto-deleting would be unsafe because Scout report schedules
// are legitimately reconciled outside SCHEDULES. Detection failure must never
// crash the worker, so its error is logged (not swallowed), the gauge is set to
// the ORPHAN_DETECTION_FAILED sentinel so a failed scan is not mistaken for
// "zero orphans", and startup continues.
export async function detectOrphanSchedules(
  scheduleClient: Client["schedule"],
  namespace: TemporalNamespace,
  declaredIds: ReadonlySet<string>,
  deletedIds: ReadonlySet<string>,
): Promise<void> {
  try {
    const orphans: string[] = [];
    for await (const summary of scheduleClient.list()) {
      if (
        isOrphanSchedule({
          scheduleId: summary.scheduleId,
          memo: summary.memo,
          namespace,
          declaredIds,
          deletedIds,
        })
      ) {
        orphans.push(summary.scheduleId);
      }
    }
    scheduleOrphans.set({ temporal_namespace: namespace }, orphans.length);
    if (orphans.length > 0) {
      console.warn(
        `Orphan schedules (live but not declared in SCHEDULES or DELETED_SCHEDULE_IDS): ${orphans.join(", ")}. Add each to DELETED_SCHEDULE_IDS (if removed) or back to SCHEDULES (if still wanted).`,
      );
    }
  } catch (error: unknown) {
    scheduleOrphans.set(
      { temporal_namespace: namespace },
      ORPHAN_DETECTION_FAILED,
    );
    console.error("Orphan schedule detection failed", error);
  }
}
