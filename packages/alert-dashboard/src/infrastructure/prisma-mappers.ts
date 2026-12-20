import { z } from "zod";

import {
  AlertEventRecordSchema,
  AlertOccurrenceRecordSchema,
  observedLastSeenAtNs,
  type AlertOccurrenceRecord,
} from "#domain/alert";
import { epochNanosecondsToInstantText } from "#shared/time";

const JsonObjectSchema = z.record(z.string(), z.unknown());

export type OccurrenceRow = {
  id: string;
  source: string;
  fingerprint: string;
  startedAtNs: bigint;
  openedAtNs: bigint;
  resolvedAtNs: bigint | null;
  lastSeenAtNs: bigint;
  missingSinceNs: bigint | null;
  absentSnapshots: number;
  firstNotifiedAtNs: bigint | null;
  haNotifiedAtNs?: bigint | null;
  lifecycleState: string;
  suppressionState: string;
  resolutionSource: string | null;
  alertname: string;
  namespace: string | null;
  severity: string;
  summary: string;
  generatorUrl: string | null;
  labels: unknown;
  annotations: unknown;
};

export function parseOccurrence(row: OccurrenceRow): AlertOccurrenceRecord {
  return AlertOccurrenceRecordSchema.parse(row);
}

/**
 * `latestSnapshotCompletedAtNs` is the latest successful reconciliation, which
 * stands in for the last-seen instant of every occurrence it observed.
 */
export function toAlertView(
  row: OccurrenceRow,
  latestSnapshotCompletedAtNs: bigint | null,
) {
  const alert = parseOccurrence(row);
  return {
    id: alert.id,
    fingerprint: alert.fingerprint,
    alertname: alert.alertname,
    namespace: alert.namespace,
    severity: alert.severity,
    summary: alert.summary,
    lifecycleState: alert.lifecycleState,
    suppressionState: alert.suppressionState,
    resolutionSource: alert.resolutionSource,
    openedAt: epochNanosecondsToInstantText(alert.openedAtNs),
    resolvedAt:
      alert.resolvedAtNs === null
        ? null
        : epochNanosecondsToInstantText(alert.resolvedAtNs),
    lastSeenAt: epochNanosecondsToInstantText(
      observedLastSeenAtNs(alert, latestSnapshotCompletedAtNs),
    ),
    generatorUrl: alert.generatorUrl,
    labels: alert.labels,
    annotations: alert.annotations,
  };
}

export function toEventView(row: {
  id: string;
  occurrenceId: string;
  type: string;
  occurredAtNs: bigint;
  source: string;
  detail: unknown;
}) {
  const event = AlertEventRecordSchema.parse({
    ...row,
    detail: row.detail === null ? null : JsonObjectSchema.parse(row.detail),
  });
  return {
    id: event.id,
    occurrenceId: event.occurrenceId,
    type: event.type,
    occurredAt: epochNanosecondsToInstantText(event.occurredAtNs),
    source: event.source,
    detail: event.detail,
  };
}

type OccurrenceGroupCount = {
  lifecycleState: string;
  severity: string;
  suppressionState: string;
  _count: { _all: number };
};

export function accumulateSummaryCounts(
  groups: readonly OccurrenceGroupCount[],
) {
  const totals = {
    open: 0,
    resolved: 0,
    critical: 0,
    warning: 0,
    info: 0,
    silenced: 0,
    inhibited: 0,
    unprocessed: 0,
  };
  for (const group of groups) {
    const count = group._count._all;
    if (group.lifecycleState === "resolved") {
      totals.resolved += count;
      continue;
    }
    if (group.lifecycleState !== "open") continue;
    switch (group.suppressionState) {
      case "none":
        totals.open += count;
        switch (group.severity) {
          case "critical":
            totals.critical += count;
            break;
          case "warning":
            totals.warning += count;
            break;
          case "info":
            totals.info += count;
            break;
          default:
            break;
        }
        break;
      case "silenced":
        totals.silenced += count;
        break;
      case "inhibited":
        totals.inhibited += count;
        break;
      case "unprocessed":
        totals.unprocessed += count;
        break;
      default:
        break;
    }
  }
  return totals;
}
