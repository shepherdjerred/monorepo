import { Context } from "@temporalio/activity";
import { gatewayWorkloadKey } from "@shepherdjerred/llm-runtime/credentials";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import {
  createHubSecurityClient,
  resolveHubSecurityConfig,
  type HubSecurityClient,
  type HubSecurityFindingSummary,
} from "#lib/security/client.ts";
import {
  mainVulnFindingFingerprint,
  type MainVulnScanResult,
} from "#shared/reports/main-vuln-scan-report.ts";
import {
  readJson,
  writeJson,
  reportReceiptStore,
} from "#activities/reports/report-object-store.ts";
import { loadMainVulnObservations } from "./spill.ts";
import { assessmentGroups, type AssessmentGroup } from "./assessment-groups.ts";
import { loadThreatData } from "./assessment-feeds.ts";
import {
  canPromote,
  investigate,
  AssessmentSchema,
  type Assessment,
} from "./assessment-model.ts";

const actor = {
  key: "system:temporal-security-assessment",
  kind: "system",
  name: "Security assessment",
} as const;
const projectSlug = "monorepo";
type Input = {
  result: MainVulnScanResult;
  clusterInventoryUnavailable: boolean;
  suppressedFingerprints: string[];
};

async function existingAssessments(client: HubSecurityClient) {
  const assessments = new Map<string, HubSecurityFindingSummary>();
  for (let offset = 0; ; offset += 500) {
    const rows = await client.listFindings({ projectSlug, offset, limit: 500 });
    for (const row of rows)
      if (row.fingerprint?.startsWith("triage:") === true)
        assessments.set(row.fingerprint, row);
    if (rows.length < 500) return assessments;
  }
}

export function findingDetails(group: AssessmentGroup, result: Assessment) {
  const { evidence } = group;
  const target = evidence.targets.join(", ");
  const title =
    evidence.source === "image"
      ? "Review image " + target
      : evidence.packages.join(", ") + " in " + target;
  return {
    actor,
    projectSlug,
    fingerprint: group.fp,
    evidenceKey: group.key,
    title: title.slice(0, 300),
    severity: evidence.critical ? ("critical" as const) : ("high" as const),
    category:
      result.outcome === "decision" ? "assessed-decision" : "assessed-risk",
    impact: result.impact.slice(0, 20_000),
    description: [
      "Recommendation: " + result.recommendation,
      "Basis: " + result.rationale,
      "Assessment: " +
        result.outcome +
        " · Confidence: " +
        result.confidence +
        " · Effort: " +
        result.effort,
      "Evidence: " +
        result.advisory +
        " · " +
        evidence.source +
        " · " +
        evidence.targets.join(", "),
      "Workloads: " + (evidence.workloads.join(", ") || "unknown"),
      "Packages: " + evidence.packages.join(", "),
      "Possible Renovate PRs: " +
        ((evidence.possibleRenovatePRs ?? []).join(", ") || "none identified"),
      "Known exploited matches: " +
        (evidence.kev.join(", ") || "none identified"),
      "Affected versions (installed → reported fix): " +
        [
          ...new Set(
            group.rows.map(
              (row) =>
                row.pkgName +
                " " +
                row.installedVersion +
                " → " +
                (row.fixedVersion ?? "unknown"),
            ),
          ),
        ]
          .sort()
          .join(", "),
      "Related advisories: " + evidence.advisories.join(", "),
    ]
      .join("\n\n")
      .slice(0, 50_000),
  };
}

export async function reconcileMissing(
  client: HubSecurityClient,
  input: Input,
  existing: Map<string, HubSecurityFindingSummary>,
  active: Set<string>,
) {
  const { result } = input;
  if (
    input.clusterInventoryUnavailable ||
    result.exitCode !== 0 ||
    (result.warnings?.length ?? 0) > 0 ||
    (result.scannedImageCount ?? 0) === 0
  )
    return;
  for (const [fp, row] of existing) {
    if (
      !active.has(fp) &&
      (row.status === "open" || row.status === "in_progress")
    ) {
      await client.updateFinding({
        actor,
        ref: row.id,
        status: "fixed",
        commit: result.repoSha,
      });
    }
  }
}

type Batch = {
  stats: {
    assessed: number;
    cached: number;
    deferred: number;
    promoted: number;
    uncertain: number;
    budgetExhausted: boolean;
    errors: number;
    estimatedCostUsd: number;
    unpricedRequests: number;
  };
  hasKey: boolean;
  cache: {
    get: (key: string) => Promise<Assessment | undefined>;
    put: (key: string, value: Assessment) => Promise<void>;
  };
  infer: typeof investigate;
  heartbeat: () => void;
  signal: AbortSignal;
  deadline: number;
  client: HubSecurityClient;
  result: MainVulnScanResult;
};

async function evaluate(
  batch: Batch,
  group: AssessmentGroup,
  previous?: HubSecurityFindingSummary,
) {
  const { stats, hasKey, signal, heartbeat, deadline } = batch;
  if (
    !hasKey ||
    stats.budgetExhausted ||
    stats.errors >= 3 ||
    Date.now() > deadline
  )
    return;
  try {
    return await batch.infer(
      group,
      { signal, heartbeat },
      stats,
      previous?.decisions?.[0]?.rationale,
    );
  } catch (error) {
    signal.throwIfAborted();
    if (providerBudgetFailure(error) === undefined) stats.errors++;
    else stats.budgetExhausted = true;
    return;
  }
}

export async function assessGroup(
  batch: Batch,
  group: AssessmentGroup,
  previous: HubSecurityFindingSummary | undefined,
) {
  const { stats, cache, client, result } = batch;
  const requested = previous?.reassessmentRequested === true;
  const prior = await cache.get(group.key);
  const cached = prior !== undefined && !requested;
  const assessment = cached
    ? prior
    : await evaluate(batch, group, requested ? previous : undefined);
  if (assessment === undefined) {
    stats.deferred++;
    return;
  }
  if (cached) stats.cached++;
  else stats.assessed++;
  if (assessment.outcome === "uncertain") stats.uncertain++;
  if (shouldSubmit(group, assessment, previous)) {
    await client.upsertFinding({
      ...findingDetails(group, assessment),
      commit: result.repoSha,
      ...(previous?.status === "fixed" ? { status: "open" as const } : {}),
    });
    stats.promoted++;
  }
  if (!cached) await cache.put(group.key, assessment);
}

export function shouldSubmit(
  group: AssessmentGroup,
  assessment: Assessment,
  previous: HubSecurityFindingSummary | undefined,
) {
  if (previous === undefined || previous.status === "fixed")
    return canPromote(group, assessment);
  return (
    previous.reassessmentRequested === true ||
    previous.evidenceKey !== group.key
  );
}

async function assessMainVulnScan(input: Input): Promise<void> {
  const { result } = input;
  const config = resolveHubSecurityConfig();
  if (config === undefined) throw new Error("Security assessment requires Hub");
  const context = Context.current();
  const signal = context.cancellationSignal;
  const heartbeat = () => {
    context.heartbeat("assessing vulnerability groups");
  };
  const deadline = Date.now() + 20 * 60 * 1000;
  const client = createHubSecurityClient({ ...config, signal });
  const store = reportReceiptStore();
  const raw = await loadMainVulnObservations(result);
  const suppressed = new Set(input.suppressedFingerprints);
  const rows = raw.filter(
    (row) => !suppressed.has(mainVulnFindingFingerprint(row)),
  );
  const feeds = await loadThreatData(
    rows.map((r) => r.vulnerabilityId),
    signal,
    heartbeat,
  );
  const groups = assessmentGroups(rows, feeds);
  const existing = await existingAssessments(client);
  const active = new Set(assessmentGroups(raw, feeds).map((g) => g.fp));
  await reconcileMissing(client, input, existing, active);
  const stats = {
    groups: groups.length,
    assessed: 0,
    errors: 0,
    estimatedCostUsd: 0,
    unpricedRequests: 0,
    prsAvailable: feeds.proposals !== undefined,
    cached: 0,
    deferred: 0,
    promoted: 0,
    uncertain: 0,
    budgetExhausted: false,
    kevAvailable: feeds.kev !== undefined,
    epssAvailable: feeds.epss !== undefined,
  };
  const hasKey =
    gatewayWorkloadKey("temporal-security-assessment", Bun.env) !== undefined;
  const cachePath = (key: string) =>
    store.prefix + "/security-assessments/" + key + ".json";
  const batch: Batch = {
    stats,
    hasKey,
    cache: {
      get: async (key) => {
        const prior = await readJson(
          store,
          cachePath(key),
          AssessmentSchema,
          signal,
        );
        return prior?.value;
      },
      put: (key, value) => writeJson(store, cachePath(key), value),
    },
    infer: investigate,
    heartbeat,
    signal,
    deadline,
    client,
    result,
  };
  for (const group of groups) {
    heartbeat();
    signal.throwIfAborted();
    await assessGroup(batch, group, existing.get(group.fp));
  }
  await client.logScan({
    actor,
    projectSlug,
    kind: "security-assessment",
    title: "Daily security assessment",
    commit: result.repoSha,
    startedAt: result.observedAt,
    finishedAt: new Date().toISOString(),
    summary: "Read-only assessment of grouped Trivy observations",
    stats: { ...stats, hasKey },
  });
  if (!hasKey || stats.errors > 0)
    throw new Error(
      "Security assessment incomplete. Check gateway configuration and scan statistics.",
    );
}

export const securityAssessmentActivities = { assessMainVulnScan };
export type SecurityAssessmentActivities = typeof securityAssessmentActivities;
