import { severityRank } from "@shepherdjerred/ops-model/severity.ts";
import type { Signal } from "@shepherdjerred/ops-model/snapshot.ts";

const VELERO_BACKUP_FAILURE_ALERTS = new Set([
  "VeleroBackupResourceFailed",
  "VeleroBackupFailed",
  "VeleroBackupFailing",
  "VeleroBackupPartialFailures",
  "VeleroLargeVolumeBackupFailed",
]);

function stringAttr(signal: Signal, key: string): string | undefined {
  const value = signal.attributes[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function maintenanceDedupKey(signal: Signal): string | undefined {
  if (signal.kind === "ci-maintenance-blocked") {
    const kind = stringAttr(signal, "maintenanceKind");
    return kind === undefined ? undefined : `ci-maintenance:${kind}`;
  }
  if (signal.kind === "backup-failure") {
    const schedule = stringAttr(signal, "schedule");
    return schedule === undefined ? undefined : `velero-backup:${schedule}`;
  }
  if (signal.kind === "schedule-failure") {
    const scheduleId = stringAttr(signal, "scheduleId");
    if (scheduleId === undefined) return undefined;
    const ns = stringAttr(signal, "temporalNamespace") ?? "-";
    return `temporal-schedule:${ns}:${scheduleId}`;
  }
  return undefined;
}

function alertDedupKey(signal: Signal): string | undefined {
  const alertname = stringAttr(signal, "alertname");
  if (alertname === undefined) return undefined;
  if (alertname === "CiMaintenanceStreamBlocked") {
    const stream = stringAttr(signal, "stream");
    return stream === undefined ? undefined : `ci-maintenance:${stream}`;
  }
  if (VELERO_BACKUP_FAILURE_ALERTS.has(alertname)) {
    const schedule = stringAttr(signal, "schedule");
    return schedule === undefined ? undefined : `velero-backup:${schedule}`;
  }
  if (alertname === "TemporalScheduledCurrentFailure") {
    const schedule = stringAttr(signal, "schedule");
    if (schedule === undefined) return undefined;
    const ns = stringAttr(signal, "temporalNamespace") ?? "-";
    return `temporal-schedule:${ns}:${schedule}`;
  }
  return undefined;
}

/**
 * Shared operational identity for failures surfaced by both Maintenance and
 * Prometheus Alerts so `needsMe` counts each underlying problem once while
 * keeping both signals visible in their sections.
 */
function maintenanceAlertDedupKey(signal: Signal): string | undefined {
  if (signal.section === "maintenance") return maintenanceDedupKey(signal);
  if (signal.section === "alerts" && signal.kind === "alert") {
    return alertDedupKey(signal);
  }
  return undefined;
}

function pvcAlertKey(signal: Signal): string | undefined {
  if (signal.section !== "alerts" || signal.kind !== "alert") return undefined;
  const pvc = stringAttr(signal, "persistentvolumeclaim");
  if (pvc === undefined) return undefined;
  const namespace = stringAttr(signal, "namespace") ?? "-";
  return `${namespace}:${pvc}`;
}

function compareNeedsMeCandidate(left: Signal, right: Signal): number {
  const bySeverity = severityRank(right.severity) - severityRank(left.severity);
  if (bySeverity !== 0) return bySeverity;
  // On equal severity, prefer the structured Maintenance signal (direct
  // workflow/pipeline/Backup CR context) over the mirrored Alertmanager row.
  const leftMaintenance = left.section === "maintenance" ? 0 : 1;
  const rightMaintenance = right.section === "maintenance" ? 0 : 1;
  if (leftMaintenance !== rightMaintenance) {
    return leftMaintenance - rightMaintenance;
  }
  const bySince = (left.since ?? "").localeCompare(right.since ?? "");
  return bySince === 0 ? left.id.localeCompare(right.id) : bySince;
}

function pushGrouped(
  map: Map<string, Signal[]>,
  key: string,
  signal: Signal,
): void {
  const group = map.get(key);
  if (group === undefined) map.set(key, [signal]);
  else group.push(signal);
}

function isUnlabeledCiBlockedAlert(signal: Signal): boolean {
  return (
    signal.section === "alerts" &&
    signal.kind === "alert" &&
    stringAttr(signal, "alertname") === "CiMaintenanceStreamBlocked"
  );
}

function suppressMaintenanceDuplicates(
  byMaintenanceKey: ReadonlyMap<string, Signal[]>,
  suppressedIds: Set<string>,
): void {
  for (const group of byMaintenanceKey.values()) {
    if (group.length <= 1) continue;
    const [, ...duplicates] = group.toSorted(compareNeedsMeCandidate);
    for (const duplicate of duplicates) {
      suppressedIds.add(duplicate.id);
    }
  }
}

function suppressPvcCascades(
  byPvcKey: ReadonlyMap<string, Signal[]>,
  suppressedIds: Set<string>,
): void {
  for (const group of byPvcKey.values()) {
    if (group.length <= 1) continue;
    const maxRank = Math.max(
      ...group.map((signal) => severityRank(signal.severity)),
    );
    for (const signal of group) {
      if (severityRank(signal.severity) < maxRank) {
        suppressedIds.add(signal.id);
      }
    }
  }
}

/**
 * Suppress redundant `needsMe` flags without hiding any signal:
 * 1. When both Alerts and Maintenance report the same maintenance stream,
 *    Velero backup schedule, or Temporal schedule failure, only the highest-
 *    severity (or Maintenance on ties) representative stays `needsMe: true`.
 * 2. When multiple alerts fire for the same `(namespace, persistentvolumeclaim)`,
 *    lower-severity cascading alerts drop `needsMe` while the highest-severity
 *    alert for that PVC stays `needsMe: true`.
 */
export function deduplicateNeedsMe(signals: readonly Signal[]): Signal[] {
  const suppressedIds = new Set<string>();
  const byMaintenanceKey = new Map<string, Signal[]>();
  const byPvcKey = new Map<string, Signal[]>();
  const hasBlockedMaintenance = signals.some(
    (signal) =>
      signal.needsMe &&
      signal.section === "maintenance" &&
      signal.kind === "ci-maintenance-blocked",
  );

  for (const signal of signals) {
    if (!signal.needsMe) continue;
    const maintKey = maintenanceAlertDedupKey(signal);
    if (maintKey !== undefined) {
      pushGrouped(byMaintenanceKey, maintKey, signal);
    } else if (hasBlockedMaintenance && isUnlabeledCiBlockedAlert(signal)) {
      suppressedIds.add(signal.id);
    }
    const pvcKey = pvcAlertKey(signal);
    if (pvcKey !== undefined) pushGrouped(byPvcKey, pvcKey, signal);
  }

  suppressMaintenanceDuplicates(byMaintenanceKey, suppressedIds);
  suppressPvcCascades(byPvcKey, suppressedIds);

  if (suppressedIds.size === 0) return [...signals];
  return signals.map((signal) =>
    suppressedIds.has(signal.id) ? { ...signal, needsMe: false } : signal,
  );
}
