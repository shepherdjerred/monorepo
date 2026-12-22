import type { HubRailStatusEntry } from "@shepherdjerred/console-client/hub-search";

export type RailStatusSnapshot = {
  readonly fresh: {
    readonly sections: readonly {
      readonly signals: readonly {
        readonly source: string;
        readonly severity: string;
      }[];
      readonly metrics: readonly {
        readonly id: string;
        readonly source: string;
        readonly value: unknown;
      }[];
    }[];
  };
} | null;

function railToneFromSeverity(
  criticalCount: number,
  warningCount: number,
): HubRailStatusEntry["tone"] {
  if (criticalCount > 0) return "error";
  if (warningCount > 0) return "warning";
  return "ok";
}

export function deriveRailStatusFromOps(
  summary: { critical: number; warning: number; open: number },
  snapshot: RailStatusSnapshot,
): Record<string, HubRailStatusEntry> {
  const consoles: Record<string, HubRailStatusEntry> = {
    hub: {
      tone: railToneFromSeverity(summary.critical, summary.warning),
      count: summary.open,
      label:
        summary.open === 0
          ? "No open alerts"
          : `${String(summary.open)} open alerts`,
    },
  };

  if (snapshot === null) {
    return consoles;
  }

  const allSignals = snapshot.fresh.sections.flatMap(
    (section) => section.signals,
  );
  const bySource = (source: string) =>
    allSignals.filter((signal) => signal.source === source);

  const trackerSignals = bySource("tracker");
  const trackerWarnings = trackerSignals.filter(
    (signal) => signal.severity === "warning" || signal.severity === "error",
  );
  const trackerTriageMetric = snapshot.fresh.sections
    .flatMap((section) => section.metrics)
    .find(
      (metric) => metric.source === "tracker" && /triage/iu.test(metric.id),
    );
  const triageCount =
    typeof trackerTriageMetric?.value === "number"
      ? Math.max(0, Math.round(trackerTriageMetric.value))
      : trackerWarnings.length;
  consoles["tracker"] = {
    tone: triageCount > 0 ? "warning" : "ok",
    ...(triageCount > 0 ? { count: triageCount } : {}),
    label:
      triageCount === 0
        ? "Triage queue clear"
        : `${String(triageCount)} awaiting triage`,
  };

  const deliverySignals = bySource("delivery");
  const deliveryErrors = deliverySignals.filter(
    (signal) => signal.severity === "error",
  ).length;
  const deliveryWarnings = deliverySignals.filter(
    (signal) => signal.severity === "warning",
  ).length;
  const deliveryAttention = deliveryErrors + deliveryWarnings;
  consoles["delivery"] = {
    tone: railToneFromSeverity(deliveryErrors, deliveryWarnings),
    ...(deliveryAttention > 0 ? { count: deliveryAttention } : {}),
    label:
      deliveryAttention === 0
        ? "Releases healthy"
        : `${String(deliveryAttention)} delivery items`,
  };

  const errorSignals = bySource("bugsink");
  const errorCritical = errorSignals.filter(
    (signal) => signal.severity === "error",
  ).length;
  const errorWarn = errorSignals.filter(
    (signal) => signal.severity === "warning",
  ).length;
  const errorCount = errorCritical + errorWarn;
  consoles["errors"] = {
    tone: railToneFromSeverity(errorCritical, errorWarn),
    ...(errorCount > 0 ? { count: errorCount } : {}),
    label:
      errorCount === 0
        ? "No active error spikes"
        : `${String(errorCount)} error signals`,
  };

  return consoles;
}
