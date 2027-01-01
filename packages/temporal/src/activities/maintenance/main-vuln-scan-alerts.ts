import {
  loadMainVulnObservations,
  type MainVulnScanSpillStore,
} from "./vuln/spill.ts";
import { archiveScan } from "./vuln/archive.ts";
import { createAlertmanagerPoster } from "#lib/alertmanager.ts";
import {
  createHubSecurityClient,
  HubSecurityTrpcError,
  resolveHubSecurityConfig,
  type HubSecurityActorInput,
  type HubSecurityClient,
  type HubSecurityFindingStatus,
  type HubSecurityFindingSummary,
} from "#lib/security/client.ts";
import {
  buildMainVulnScanAlert,
  MAIN_VULN_SCAN_ALERT_TTL_MS,
  type MainVulnScanAlertInput,
} from "#shared/alerts/main-vuln-scan-alert.ts";
import {
  countCriticalVulnerabilities,
  mainVulnFindingFingerprint,
  type MainVulnScanVulnerability,
  type SyncMainVulnFindingsInput,
  type SyncMainVulnFindingsResult,
} from "#shared/reports/main-vuln-scan-report.ts";

const MONOREPO_PROJECT_SLUG = "monorepo";
const MONOREPO_PROJECT_NAME = "Monorepo";
const MONOREPO_REPO_URL = "https://github.com/shepherdjerred/monorepo";

const TRIVY_SYNC_ACTOR: HubSecurityActorInput = {
  key: "system:temporal-main-vuln-scan",
  kind: "system",
  name: "Temporal main-vuln-scan",
};

const SUPPRESSED_STATUSES: ReadonlySet<HubSecurityFindingStatus> = new Set([
  "accepted_risk",
  "false_positive",
]);

function isTrivyFingerprint(fingerprint: string): boolean {
  return (
    fingerprint.startsWith("trivy:fs:") || fingerprint.startsWith("trivy:img:")
  );
}

function deduplicateByFingerprint(
  vulnerabilities: readonly MainVulnScanVulnerability[],
): Map<string, MainVulnScanVulnerability> {
  const byFingerprint = new Map<string, MainVulnScanVulnerability>();
  for (const vulnerability of vulnerabilities) {
    const fp = mainVulnFindingFingerprint(vulnerability);
    const existing = byFingerprint.get(fp);
    if (
      existing === undefined ||
      (existing.severity !== "CRITICAL" &&
        vulnerability.severity === "CRITICAL")
    ) {
      byFingerprint.set(fp, vulnerability);
    }
  }
  return byFingerprint;
}

async function readSuppressions(client: HubSecurityClient) {
  const suppressed = new Set<string>();
  for (let offset = 0; ; offset += 500) {
    const rows = await client.listFindings({
      projectSlug: MONOREPO_PROJECT_SLUG,
      statuses: [...SUPPRESSED_STATUSES],
      includeArchived: true,
      offset,
      limit: 500,
    });
    for (const row of rows) {
      if (
        row.fingerprint !== null &&
        isTrivyFingerprint(row.fingerprint) &&
        SUPPRESSED_STATUSES.has(row.status)
      )
        suppressed.add(row.fingerprint);
    }
    if (rows.length < 500) return suppressed;
  }
}

export type SyncMainVulnFindingsDependencies = {
  readonly client?: HubSecurityClient;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly spillStore?: MainVulnScanSpillStore;
};

async function logScanEnsuringProject(
  client: HubSecurityClient,
  input: SyncMainVulnFindingsInput,
  totalVulnerabilities: number,
) {
  const { result } = input;
  const scope =
    result.scannedImageCount !== undefined && result.scannedImageCount > 0
      ? `main fs + ${String(result.scannedImageCount)} cluster images`
      : "main fs";
  const scanPayload = {
    actor: TRIVY_SYNC_ACTOR,
    projectSlug: MONOREPO_PROJECT_SLUG,
    kind: "trivy-daily",
    title: "Daily Trivy vulnerability scan",
    commit: result.repoSha,
    scope,
    summary: "Raw observations are available in Hub Reports.",
    stats: {
      totalVulnerabilities,
      scannedImageCount: result.scannedImageCount ?? 0,
      warningCount:
        (result.warnings?.length ?? 0) +
        (input.clusterInventoryUnavailable === true ? 1 : 0),
    },
    startedAt: result.observedAt,
    finishedAt: result.observedAt,
  };
  try {
    return await client.logScan(scanPayload);
  } catch (error: unknown) {
    if (error instanceof HubSecurityTrpcError && error.code === "NOT_FOUND") {
      await client.upsertProject({
        actor: TRIVY_SYNC_ACTOR,
        slug: MONOREPO_PROJECT_SLUG,
        name: MONOREPO_PROJECT_NAME,
        repoUrl: MONOREPO_REPO_URL,
        defaultBranch: "main",
      });
      return client.logScan(scanPayload);
    }
    throw error;
  }
}

/** Keep coverage metadata in Security, never create or close SEC records. */
export async function syncMainVulnFindingsToHubSecurity(
  input: SyncMainVulnFindingsInput,
  deps: SyncMainVulnFindingsDependencies = {},
): Promise<SyncMainVulnFindingsResult> {
  const { result } = input;
  let client = deps.client;
  if (client === undefined) {
    const config = resolveHubSecurityConfig(deps.env ?? Bun.env);
    if (config === undefined) {
      return {
        activeCriticalCount: countCriticalVulnerabilities(result),
        suppressedCriticalCount: 0,
        syncedCount: 0,
        suppressedFingerprints: [],
        hubSynced: false,
      };
    }
    client = createHubSecurityClient({
      baseUrl: config.baseUrl,
      token: config.token,
    });
  }

  const vulnerabilities = await loadMainVulnObservations(
    result,
    deps.spillStore,
  );
  await logScanEnsuringProject(client, input, vulnerabilities.length);
  const suppressed = await readSuppressions(client);
  const byFingerprint = deduplicateByFingerprint(vulnerabilities);
  let activeCriticalCount = 0;
  let suppressedCriticalCount = 0;
  const suppressedFingerprints: string[] = [];
  for (const [fp, v] of byFingerprint) {
    if (suppressed.has(fp)) {
      suppressedFingerprints.push(fp);
      if (v.severity === "CRITICAL") suppressedCriticalCount++;
    } else if (v.severity === "CRITICAL") activeCriticalCount++;
  }
  return {
    activeCriticalCount,
    suppressedCriticalCount,
    syncedCount: byFingerprint.size,
    suppressedFingerprints,
    hubSynced: true,
  };
}

/**
 * Evaluate active findings only. A current operator choice stops the reminder
 * until its review date or a change in assessment evidence.
 */
export function needsSecurityReview(
  row: Pick<
    HubSecurityFindingSummary,
    | "category"
    | "severity"
    | "decisions"
    | "decisionStale"
    | "reassessmentRequested"
  >,
  now: Date,
) {
  if (row.decisionStale === true) return true;
  if (row.reassessmentRequested === true) return false;
  const latest = row.decisions?.[0];
  if (latest?.action === "prioritize") return false;
  if (latest?.until != null) return Date.parse(latest.until) <= now.getTime();
  return row.category === "assessed-decision" || row.severity === "critical";
}

async function publishSecurityReviewAlert(): Promise<void> {
  const config = resolveHubSecurityConfig();
  const url = Bun.env["ALERTMANAGER_URL"];
  if (config === undefined || url === undefined || url === "")
    throw new Error("Security review requires Hub and Alertmanager");
  const client = createHubSecurityClient(config);
  const now = new Date();
  const refs = new Set<string>();
  for (let offset = 0; ; offset += 500) {
    const rows = await client.listFindings({
      projectSlug: MONOREPO_PROJECT_SLUG,
      statuses: ["open", "in_progress"],
      offset,
      limit: 500,
    });
    for (const row of rows)
      if (needsSecurityReview(row, now)) refs.add(row.identifier);
    if (rows.length < 500) break;
  }
  const summary =
    refs.size === 0
      ? "No outstanding Security decisions."
      : `Security needs your review on ${String(refs.size)} finding(s).`;
  const description = [
    summary,
    ...[...refs].sort().slice(0, 10),
    "See Security → Decisions in Hub.",
  ].join(" ");
  await createAlertmanagerPoster(url)([
    {
      labels: {
        alertname: "SecurityDecisionRequired",
        component: "main-vuln-scan",
        severity: "critical",
      },
      annotations: { summary, description, message: description },
      startsAt: now.toISOString(),
      endsAt: new Date(
        now.getTime() + (refs.size === 0 ? 0 : MAIN_VULN_SCAN_ALERT_TTL_MS),
      ).toISOString(),
    },
  ]);
}

export const mainVulnScanAlertActivities = {
  publishSecurityReviewAlert,
  async archiveMainVulnScan(
    input: SyncMainVulnFindingsInput & {
      startedAt: string;
      suppressedFingerprints: string[];
    },
  ): Promise<void> {
    await archiveScan({
      startedAt: input.startedAt,
      result: input.result,
      observations: await loadMainVulnObservations(input.result),
      suppressed: new Set(input.suppressedFingerprints),
      incomplete:
        input.clusterInventoryUnavailable === true ||
        (input.result.warnings?.length ?? 0) > 0,
    });
  },
  async syncMainVulnFindingsToHubSecurity(
    input: SyncMainVulnFindingsInput,
  ): Promise<SyncMainVulnFindingsResult> {
    return syncMainVulnFindingsToHubSecurity(input);
  },

  async publishMainVulnScanAlerts(
    input: MainVulnScanAlertInput,
  ): Promise<void> {
    const alertmanagerUrl = Bun.env["ALERTMANAGER_URL"];
    if (alertmanagerUrl === undefined || alertmanagerUrl === "") {
      throw new Error(
        "ALERTMANAGER_URL is required to publish main vulnerability scan alerts",
      );
    }
    await createAlertmanagerPoster(alertmanagerUrl)([
      buildMainVulnScanAlert(input, new Date()),
    ]);
  },
};

export type MainVulnScanAlertActivities = typeof mainVulnScanAlertActivities;
