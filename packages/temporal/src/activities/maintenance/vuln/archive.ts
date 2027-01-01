import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import { createActivityReportEnvelope } from "#activities/reports/report-delivery.ts";
import { notificationBackend } from "#activities/reports/report-notification-store.ts";
import {
  archiveNotification,
  notificationSkipKey,
} from "#activities/reports/report-notification-policy.ts";
import { pushSkippedReportNotificationToHub } from "#activities/reports/report-hub-ingest.ts";
import {
  readJson,
  reportReceiptStore,
  writeJson,
} from "#activities/reports/report-object-store.ts";
import {
  buildMainVulnScanReport,
  MAIN_VULN_SCAN_SCHEDULE_ID,
  mainVulnFindingFingerprint,
  type MainVulnScanResult,
  type MainVulnScanVulnerability,
} from "#shared/reports/main-vuln-scan-report.ts";
import type { ActivityReportInput } from "#shared/reports/report.ts";

/** Keep every observed target and digest, sharing advisory metadata across images. */
export function inventoryRows(
  observations: readonly MainVulnScanVulnerability[],
  suppressed: ReadonlySet<string>,
): ActivityReportInput["findings"] {
  const groups = new Map<
    string,
    { row: MainVulnScanVulnerability; targets: string[]; hidden: boolean }
  >();
  for (const row of observations) {
    const hidden = suppressed.has(mainVulnFindingFingerprint(row));
    const key = JSON.stringify([
      row.vulnerabilityId,
      row.pkgName,
      row.installedVersion,
      row.fixedVersion,
      row.severity,
      row.title,
      row.primaryUrl,
      hidden,
    ]);
    const group = groups.get(key) ?? { row, targets: [], hidden };
    const image =
      row.source === "image"
        ? `${row.imageRepo ?? "image"}@${row.imageDigest ?? "unknown digest"} · `
        : "";
    group.targets.push(image + row.target);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ row, targets, hidden }) => ({
    state: hidden ? "suppressed" : "observing",
    section: row.severity,
    severity: row.severity === "CRITICAL" ? "critical" : "warning",
    summary: `${row.vulnerabilityId} · ${row.pkgName}@${row.installedVersion}`,
    detail: [
      row.title,
      row.fixedVersion === undefined
        ? "No published fix"
        : `Fixed in ${row.fixedVersion}`,
      row.primaryUrl,
      ...targets.sort(),
    ]
      .filter(Boolean)
      .join(" — "),
    evidenceReceiptIds: ["trivy-scan"],
  }));
}

const Baseline = z.object({
  reportRunId: z.string(),
  observedAt: z.string(),
  fingerprints: z.array(z.string()),
  comparison: z.string(),
});

/** Store the raw snapshot separately from the seven-day workflow hand-off.
 * Only complete inventories can replace the comparison baseline. */
export async function archiveScan(input: {
  startedAt: string;
  result: MainVulnScanResult;
  observations: MainVulnScanVulnerability[];
  suppressed: ReadonlySet<string>;
  incomplete: boolean;
}): Promise<void> {
  const { result, observations, startedAt, incomplete } = input;
  const store = reportReceiptStore();
  const namespace = Context.current().info.namespace;
  const prefix = `reports/trivy/${namespace}`;
  const base = buildMainVulnScanReport(startedAt, result);
  const envelope = createActivityReportEnvelope({
    ...base,
    findings: inventoryRows(observations, input.suppressed),
    execution: incomplete ? "partial" : "complete",
    verdict: incomplete ? "inconclusive" : base.verdict,
    actions: [],
    limitations: base.limitations.filter(
      (line) => !line.startsWith("Full cluster-image vulnerability list"),
    ),
  });
  const key = `${prefix}/baseline.json`;
  const prior = await readJson(store, key, Baseline);
  const before = new Set(prior?.value.fingerprints);
  const now = new Set(
    observations.map((row) => mainVulnFindingFingerprint(row)),
  );
  const comparison = incomplete
    ? "Coverage incomplete. No resolutions inferred."
    : prior === undefined
      ? "First complete inventory."
      : prior.value.reportRunId === envelope.reportRunId
        ? prior.value.comparison
        : `Since the previous complete scan: ${String(now.difference(before).size)} new and ${String(before.difference(now).size)} absent advisory/package targets.`;
  await writeJson(store, `${prefix}/${envelope.reportRunId}.json`, {
    observedAt: result.observedAt,
    repoSha: result.repoSha,
    incomplete,
    observations,
  });
  const backend = notificationBackend(store);
  const { report, observationKey } = await archiveNotification(
    {
      ...envelope,
      headline: incomplete
        ? "Trivy coverage incomplete. See scan limitations."
        : envelope.headline,
      synthesis: comparison,
    },
    { namespace, backend },
  );
  const skipped = {
    outcome: "skipped" as const,
    reason: "archived" as const,
    reportRunId: report.reportRunId,
    reportType: report.reportType,
    scheduleId: MAIN_VULN_SCAN_SCHEDULE_ID,
    completedAt: report.completedAt,
    observationKey,
  };
  const { pushed } = await pushSkippedReportNotificationToHub({
    report,
    skipped,
  });
  if (pushed !== 1)
    throw new Error("Full Trivy inventory did not reach Hub Reports");
  const skipKey = notificationSkipKey(report, namespace);
  await backend.writeSkip(skipKey, skipped);
  if (!(await backend.readSkip(skipKey)))
    throw new Error("Missing Trivy archive heartbeat");
  if (
    !incomplete &&
    (prior === undefined ||
      Date.parse(prior.value.observedAt) < Date.parse(result.observedAt))
  ) {
    await writeJson(
      store,
      key,
      {
        reportRunId: report.reportRunId,
        observedAt: result.observedAt,
        fingerprints: [...now],
        comparison,
      },
      { expectedEtag: prior?.etag },
    );
  }
}
