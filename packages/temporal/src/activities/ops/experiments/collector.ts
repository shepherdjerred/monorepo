import { fetchExperimentsReviewSummary } from "@shepherdjerred/ops-clients/experiments/client.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import {
  experimentDisplayRef,
  experimentHubUrl,
  type OpsDueExperiment,
  type OpsExperimentsReviewSummary,
} from "@shepherdjerred/ops-model/experiments.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";
import {
  APP_HOSTS,
  EXPERIMENTS_REVIEW_PATH,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { resolveAgentsTargetFromEnv } from "#activities/ops/agents/owner-wakeups-enqueue.ts";
import {
  metric,
  truncate,
  type OpsCollection,
  type SectionMetric,
} from "#activities/ops/ops-types.ts";
import { nudgeDueExperimentOwnersSafely, pacificDateString } from "./nudges.ts";

/** Matches `ops-clients` default HTTP timeout (15 s), well within the 60 s ops collector activity budget. */
export const EXPERIMENTS_COLLECTOR_TIMEOUT_MS = 15_000;

const experimentNudgeSeenByDay = new Map<string, string>();

const MAX_DUE_EXPERIMENT_LINKS = 5;
const DETAIL_BUDGET = 500;

function formatDueEntry(item: OpsDueExperiment): string {
  const ref = experimentDisplayRef(item);
  const evidence =
    item.evidenceCount === 0
      ? "0 evidence"
      : `${String(item.evidenceCount)} evidence`;
  const dueNote =
    item.overdueDays > 0
      ? `${String(item.overdueDays)}d overdue`
      : `due ${item.reviewDate}`;
  return `${ref} ${item.title} (${item.owner}, ${evidence}, ${dueNote})`;
}

function buildDueDetail(
  summary: OpsExperimentsReviewSummary,
): string | undefined {
  const prefixParts: string[] = [];
  if (summary.runningCount !== undefined) {
    prefixParts.push(`Running: ${String(summary.runningCount)}`);
  }
  if (summary.missingEvidenceCount !== undefined) {
    const duePart =
      summary.dueMissingEvidenceCount === undefined
        ? ""
        : ` (${String(summary.dueMissingEvidenceCount)} due)`;
    prefixParts.push(
      `Missing evidence: ${String(summary.missingEvidenceCount)}${duePart}`,
    );
  }
  const items = summary.dueExperiments.map((item) => formatDueEntry(item));
  const extraCount = summary.dueCount - summary.dueExperiments.length;
  if (summary.dueTruncated && extraCount > 0) {
    items.push(`+${String(extraCount)} more`);
  }
  if (prefixParts.length === 0 && items.length === 0) return undefined;
  const header = prefixParts.join(" · ");
  const list = items.join("; ");
  const combined =
    header !== "" && list !== "" ? `${header} — ${list}` : header || list;
  return truncate(combined, DETAIL_BUDGET);
}

function buildDueAttributes(
  summary: OpsExperimentsReviewSummary,
): Record<string, string | number | boolean> {
  const attributes: Record<string, string | number | boolean> = {
    dueCount: summary.dueCount,
    ...(summary.runningCount === undefined
      ? {}
      : { runningCount: summary.runningCount }),
    ...(summary.missingEvidenceCount === undefined
      ? {}
      : { missingEvidenceCount: summary.missingEvidenceCount }),
    ...(summary.dueMissingEvidenceCount === undefined
      ? {}
      : { dueMissingEvidenceCount: summary.dueMissingEvidenceCount }),
    ...(summary.dueTruncated ? { dueTruncated: true } : {}),
  };
  if (summary.dueExperiments.length > 0) {
    attributes["dueIds"] = truncate(
      summary.dueExperiments
        .map((item) => experimentDisplayRef(item))
        .join(", "),
      300,
    );
    const owners = [
      ...new Set(summary.dueExperiments.map((item) => item.owner)),
    ];
    attributes["dueOwners"] = truncate(owners.join(", "), 300);
  }
  return attributes;
}

function buildMetrics(summary: OpsExperimentsReviewSummary): SectionMetric[] {
  const metrics: SectionMetric[] = [
    metric({
      section: "work",
      source: "experiments",
      id: METRIC_IDS.experimentsDue,
      label: "Experiments due for review",
      value: summary.dueCount,
      unit: "count",
      severity: summary.dueCount > 0 ? "info" : "ok",
    }),
  ];
  if (summary.runningCount !== undefined) {
    metrics.push(
      metric({
        section: "work",
        source: "experiments",
        id: METRIC_IDS.experimentsRunning,
        label: "Running experiments",
        value: summary.runningCount,
        unit: "count",
      }),
    );
  }
  if (summary.missingEvidenceCount !== undefined) {
    const severity =
      (summary.dueMissingEvidenceCount ?? 0) > 0
        ? "warning"
        : summary.missingEvidenceCount > 0
          ? "info"
          : "ok";
    metrics.push(
      metric({
        section: "work",
        source: "experiments",
        id: METRIC_IDS.experimentsMissingEvidence,
        label: "Running without evidence",
        value: summary.missingEvidenceCount,
        unit: "count",
        severity,
      }),
    );
  }
  return metrics;
}

export function mapExperimentsReviewSummary(
  summary: OpsExperimentsReviewSummary,
): OpsCollection {
  const signals: SignalInput[] = [];
  if (summary.dueCount > 0) {
    const hasOverdue = summary.dueExperiments.some(
      (item) => item.overdueDays >= 1,
    );
    const detail = buildDueDetail(summary);
    signals.push({
      id: "experiments:due-for-review",
      source: "experiments",
      section: "work",
      kind: "experiments-due",
      severity: hasOverdue ? "warning" : "info",
      needsMe: true,
      title:
        summary.dueCount === 1
          ? "1 experiment due for review"
          : `${String(summary.dueCount)} experiments due for review`,
      ...(detail === undefined ? {} : { detail }),
      attributes: buildDueAttributes(summary),
      links: [
        {
          kind: "hub",
          label: "Review experiments",
          url: new URL(EXPERIMENTS_REVIEW_PATH, APP_HOSTS.hub).toString(),
        },
        ...summary.dueExperiments
          .slice(0, MAX_DUE_EXPERIMENT_LINKS)
          .map((item) => {
            const ref = experimentDisplayRef(item);
            return {
              kind: "hub" as const,
              label: truncate(`${ref} ${item.title}`, 80),
              url: experimentHubUrl(ref),
            };
          }),
      ],
    });
  } else if ((summary.missingEvidenceCount ?? 0) > 0) {
    const missing = summary.missingEvidenceCount ?? 0;
    signals.push({
      id: "experiments:missing-evidence",
      source: "experiments",
      section: "work",
      kind: "experiments-missing-evidence",
      severity: "info",
      needsMe: false,
      title:
        missing === 1
          ? "1 running experiment has no recorded evidence"
          : `${String(missing)} running experiments have no recorded evidence`,
      attributes: {
        runningCount: summary.runningCount ?? missing,
        missingEvidenceCount: missing,
      },
      links: [
        {
          kind: "hub",
          label: "View running experiments",
          url: new URL("/experiments?view=running", APP_HOSTS.hub).toString(),
        },
      ],
    });
  }
  return {
    signals,
    metrics: buildMetrics(summary),
    changes: [],
  };
}

export async function collectExperiments(
  baseUrl: string,
  fetchImpl: Fetch = fetch,
): Promise<OpsCollection> {
  const summary = await fetchExperimentsReviewSummary(baseUrl, fetchImpl);
  return mapExperimentsReviewSummary(summary);
}

/** Collects Ops Snapshot experiments data and emits bounded owner wakeup nudges. */
export async function collectExperimentsWithNudges(
  baseUrl: string,
  now: Date = new Date(),
): Promise<OpsCollection> {
  const summary = await fetchExperimentsReviewSummary(baseUrl);
  await nudgeDueExperimentOwnersSafely({
    summary,
    today: pacificDateString(now),
    agentsTarget: resolveAgentsTargetFromEnv(Bun.env),
    seenByDay: experimentNudgeSeenByDay,
  });
  return mapExperimentsReviewSummary(summary);
}
