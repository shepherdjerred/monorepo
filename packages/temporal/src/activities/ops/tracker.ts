import type {
  TrackerIssue,
  TrackerOverview,
} from "@shepherdjerred/ops-clients/tracker.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";
import { metric, truncate, type OpsCollection } from "./ops-types.ts";

/** Jerred's personal team; only urgent or operational triage items page ops `needsMe`. */
export const OWNER_TEAM_KEY = "SJ";

/** Labels that mark a personal triage issue as operationally actionable. */
const OPERATIONAL_TRIAGE_LABELS = new Set(["blocked", "urgent", "incident"]);

/**
 * Tracker priority uses 0=None, 1=Urgent, 2=High, 3=Medium, 4=Low.
 * Non-urgent personal ideas and unprioritized backlog items stay visible in the
 * Work section as informational signals without inflating operational `needsMe`.
 */
export function isOperationalTriageNeedsMe(issue: TrackerIssue): boolean {
  if (issue.team !== OWNER_TEAM_KEY) return false;
  if (issue.priority === 1 || issue.priority === 2) return true;
  if (issue.urgency === "high") return true;
  if (issue.kind === "ops") return true;
  return (
    issue.labels?.some((label) =>
      OPERATIONAL_TRIAGE_LABELS.has(label.toLowerCase()),
    ) ?? false
  );
}

export function mapTracker(overview: TrackerOverview): OpsCollection {
  const signals: SignalInput[] = overview.triage.map((issue) => ({
    id: `tracker:issue:${issue.identifier}`,
    source: "tracker",
    section: "work",
    kind: "triage-issue",
    severity: "info",
    needsMe: isOperationalTriageNeedsMe(issue),
    title: truncate(`${issue.identifier} ${issue.title}`, 200),
    since: new Date(Date.parse(issue.createdAt)).toISOString(),
    attributes: {
      team: issue.team,
      ...(issue.priority === undefined ? {} : { priority: issue.priority }),
      ...(issue.kind === undefined || issue.kind === null
        ? {}
        : { kind: issue.kind }),
      ...(issue.urgency === undefined || issue.urgency === null
        ? {}
        : { urgency: issue.urgency }),
    },
    links: [{ kind: "tracker", label: issue.identifier, url: issue.url }],
  }));
  const needsTriage = overview.triage.filter((issue) =>
    isOperationalTriageNeedsMe(issue),
  ).length;
  return {
    signals,
    metrics: [
      metric({
        section: "work",
        source: "tracker",
        id: METRIC_IDS.trackerOpen,
        label: "Open issues",
        value: overview.open.length,
        unit: "count",
      }),
      metric({
        section: "work",
        source: "tracker",
        id: METRIC_IDS.trackerTriage,
        label: "In triage",
        value: overview.triage.length,
        unit: "count",
        severity: needsTriage > 0 ? "info" : "ok",
      }),
    ],
    changes: [],
  };
}
