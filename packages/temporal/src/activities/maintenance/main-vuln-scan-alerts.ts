import {
  readSpilledClusterImageVulnerabilities,
  type MainVulnScanSpillStore,
} from "./vuln/spill.ts";
import { createAlertmanagerPoster } from "#lib/alertmanager.ts";
import {
  createHubSecurityClient,
  HubSecurityTrpcError,
  resolveHubSecurityConfig,
  type HubSecurityActorInput,
  type HubSecurityClient,
  type HubSecurityFindingStatus,
} from "#lib/security/client.ts";
import {
  buildMainVulnScanAlert,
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

function buildFindingTitle(v: MainVulnScanVulnerability): string {
  const base = `[${v.vulnerabilityId}] ${v.pkgName}@${v.installedVersion}`;
  return (v.title === undefined ? base : `${base} — ${v.title}`).slice(0, 300);
}

function buildFindingDescription(
  v: MainVulnScanVulnerability,
  remediationPrUrl?: string,
): string {
  const lines = [
    `Vulnerability: ${v.vulnerabilityId}`,
    `Package: ${v.pkgName}@${v.installedVersion}`,
    `Severity: ${v.severity}`,
    `Source: ${v.source ?? "fs"}`,
    `Target: ${v.target}`,
    v.fixedVersion === undefined
      ? "Fixed version: none published"
      : `Fixed version: ${v.fixedVersion}`,
    ...(v.imageRepo === undefined ? [] : [`Image repo: ${v.imageRepo}`]),
    ...(v.imageDigest === undefined ? [] : [`Image digest: ${v.imageDigest}`]),
    ...(v.primaryUrl === undefined ? [] : [`Reference: ${v.primaryUrl}`]),
    ...(remediationPrUrl === undefined
      ? []
      : [`Remediation PR: ${remediationPrUrl}`]),
  ];
  return lines.join("\n");
}

function isImageRepoWarned(
  fingerprint: string,
  warnings: readonly string[] | undefined,
): boolean {
  if (
    warnings === undefined ||
    warnings.length === 0 ||
    !fingerprint.startsWith("trivy:img:")
  ) {
    return false;
  }
  const parts = fingerprint.split(":");
  const repo = parts.slice(4).join(":");
  if (repo === "") return false;
  return warnings.some((warning) => warning.includes(repo));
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

async function upsertActiveFindings(params: {
  readonly client: HubSecurityClient;
  readonly scanId: string;
  readonly repoSha: string;
  readonly remediationPrUrl: string | undefined;
  readonly byFingerprint: ReadonlyMap<string, MainVulnScanVulnerability>;
}): Promise<{
  activeCriticalCount: number;
  suppressedCriticalCount: number;
  syncedCount: number;
  suppressedFingerprints: string[];
}> {
  let activeCriticalCount = 0;
  let suppressedCriticalCount = 0;
  let syncedCount = 0;
  const suppressedFingerprints: string[] = [];

  for (const [fingerprint, vulnerability] of params.byFingerprint.entries()) {
    const saved = await params.client.upsertFinding({
      actor: TRIVY_SYNC_ACTOR,
      projectSlug: MONOREPO_PROJECT_SLUG,
      scanId: params.scanId,
      fingerprint,
      title: buildFindingTitle(vulnerability),
      severity: vulnerability.severity === "CRITICAL" ? "critical" : "high",
      category:
        vulnerability.source === "image"
          ? "container-vulnerability"
          : "dependency-vulnerability",
      description: buildFindingDescription(
        vulnerability,
        params.remediationPrUrl,
      ),
      commit: params.repoSha,
      // Intentionally omit `status` so existing `accepted_risk` / `false_positive`
      // decisions in Hub Security are preserved across daily scans.
    });
    if (saved.status === "fixed") {
      await params.client.updateFinding({
        actor: TRIVY_SYNC_ACTOR,
        ref: saved.id,
        status: "open",
        commit: params.repoSha,
      });
    }
    syncedCount += 1;
    const isSuppressed = SUPPRESSED_STATUSES.has(saved.status);
    if (isSuppressed) {
      suppressedFingerprints.push(fingerprint);
    }
    if (vulnerability.severity === "CRITICAL") {
      if (isSuppressed) {
        suppressedCriticalCount += 1;
      } else {
        activeCriticalCount += 1;
      }
    }
  }

  return {
    activeCriticalCount,
    suppressedCriticalCount,
    syncedCount,
    suppressedFingerprints,
  };
}

async function markVanishedFindingsFixed(params: {
  readonly client: HubSecurityClient;
  readonly repoSha: string;
  readonly activeFingerprints: ReadonlySet<string>;
  readonly warnings: readonly string[] | undefined;
  readonly clusterInventoryUnavailable: boolean;
}): Promise<number> {
  const existingOpen = await params.client.listFindings({
    projectSlug: MONOREPO_PROJECT_SLUG,
    statuses: ["open", "in_progress"],
    limit: 500,
  });
  let retainedCriticalCount = 0;
  for (const existing of existingOpen) {
    const fp = existing.fingerprint;
    if (
      fp === null ||
      !isTrivyFingerprint(fp) ||
      params.activeFingerprints.has(fp)
    ) {
      continue;
    }
    const imageScopeSkipped =
      fp.startsWith("trivy:img:") &&
      (params.clusterInventoryUnavailable ||
        isImageRepoWarned(fp, params.warnings));
    if (imageScopeSkipped) {
      if (existing.severity === "critical") {
        retainedCriticalCount += 1;
      }
      continue;
    }
    await params.client.updateFinding({
      actor: TRIVY_SYNC_ACTOR,
      ref: existing.id,
      status: "fixed",
      commit: params.repoSha,
    });
  }
  return retainedCriticalCount;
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
    summary: result.excerpt,
    stats: {
      totalVulnerabilities,
      scannedImageCount: result.scannedImageCount ?? 0,
      warningCount: result.warnings?.length ?? 0,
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

/**
 * Syncs Trivy scan results to Hub Security:
 * - logs the scan (`kind: "trivy-daily"`),
 * - upserts every active HIGH/CRITICAL vulnerability with a deterministic
 *   fingerprint while omitting `status` so `accepted_risk` / `false_positive`
 *   triage decisions are preserved,
 * - marks previously open `trivy:*` findings that vanished as `fixed`,
 * - returns `activeCriticalCount` excluding suppressed findings.
 */
export async function syncMainVulnFindingsToHubSecurity(
  input: SyncMainVulnFindingsInput,
  deps: SyncMainVulnFindingsDependencies = {},
): Promise<SyncMainVulnFindingsResult> {
  const { result, remediation } = input;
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

  const vulnerabilities =
    result.imageVulnerabilitiesRef === undefined
      ? result.vulnerabilities
      : [
          ...result.vulnerabilities.filter((v) => v.source !== "image"),
          ...(await readSpilledClusterImageVulnerabilities(
            result.imageVulnerabilitiesRef,
            deps.spillStore,
          )),
        ];

  const scan = await logScanEnsuringProject(
    client,
    input,
    vulnerabilities.length,
  );
  const byFingerprint = deduplicateByFingerprint(vulnerabilities);
  const counts = await upsertActiveFindings({
    client,
    scanId: scan.id,
    repoSha: result.repoSha,
    remediationPrUrl: remediation?.prUrl,
    byFingerprint,
  });

  const retainedCriticalCount = await markVanishedFindingsFixed({
    client,
    repoSha: result.repoSha,
    activeFingerprints: new Set(byFingerprint.keys()),
    warnings: result.warnings,
    clusterInventoryUnavailable: input.clusterInventoryUnavailable ?? false,
  });

  return {
    ...counts,
    activeCriticalCount: counts.activeCriticalCount + retainedCriticalCount,
    hubSynced: true,
  };
}

/**
 * Publishes the scan's fire/resolve occurrence to Alertmanager and syncs
 * findings to Hub Security. Runs on TASK_QUEUES.REPORTS — the reports worker
 * owns ALERTMANAGER_URL and OPS_DASHBOARD_URL; the maintenance worker
 * deliberately has no Alertmanager or Hub access.
 */
export const mainVulnScanAlertActivities = {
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
