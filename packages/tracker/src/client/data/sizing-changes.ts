import { resolveIssuePriority } from "#domain/issue.ts";
import type { Effort, Impact, IssueKind, Urgency } from "#shared/schema.ts";
import type { CachedIssue, IssuePatch } from "./cache.ts";
import { priorities } from "./priority-display.ts";

/** Priority, kind, and sizing edits shared by single and bulk mutations. */
export type SizingChange =
  | { kind: "priority"; priority: number; priorityManual?: boolean }
  | { kind: "priorityAuto" }
  | { kind: "issueKind"; issueKind: IssueKind | null }
  | { kind: "urgency"; urgency: Urgency | null }
  | { kind: "impact"; impact: Impact | null }
  | { kind: "effort"; effort: Effort | null };

const levelLabels = { high: "High", medium: "Medium", low: "Low" } as const;
export const kindLabels: Record<IssueKind, string> = {
  bug: "Bug",
  feature: "Feature",
  improvement: "Improvement",
  ops: "Ops",
  research: "Research",
};
export const urgencyLabels: Record<Urgency, string> = levelLabels;
export const impactLabels: Record<Impact, string> = levelLabels;
export const effortLabels: Record<Effort, string> = {
  xs: "XS",
  s: "S",
  m: "M",
  l: "L",
  xl: "XL",
};

export function sizingMeta(
  issue: CachedIssue,
  change: SizingChange,
): { patch: IssuePatch; slice: IssuePatch; inverse: SizingChange } {
  const priority = {
    priority: issue.priority,
    priorityManual: issue.priorityManual,
  };
  const pinInverse: SizingChange = { kind: "priority", ...priority };
  switch (change.kind) {
    case "priority": {
      return {
        patch: resolveIssuePriority(issue, change),
        slice: priority,
        inverse: pinInverse,
      };
    }
    case "priorityAuto": {
      return {
        patch: resolveIssuePriority(issue, { priorityManual: false }),
        slice: priority,
        inverse: pinInverse,
      };
    }
    case "issueKind": {
      return {
        patch: { kind: change.issueKind },
        slice: { kind: issue.kind },
        inverse: { kind: "issueKind", issueKind: issue.kind },
      };
    }
    case "urgency": {
      return {
        patch: {
          urgency: change.urgency,
          ...resolveIssuePriority(issue, { urgency: change.urgency }),
        },
        slice: { urgency: issue.urgency, ...priority },
        inverse: { kind: "urgency", urgency: issue.urgency },
      };
    }
    case "impact": {
      return {
        patch: {
          impact: change.impact,
          ...resolveIssuePriority(issue, { impact: change.impact }),
        },
        slice: { impact: issue.impact, ...priority },
        inverse: { kind: "impact", impact: issue.impact },
      };
    }
    case "effort": {
      return {
        patch: { effort: change.effort },
        slice: { effort: issue.effort },
        inverse: { kind: "effort", effort: issue.effort },
      };
    }
  }
}

export function sizingSummary(
  change: SizingChange,
  issue: CachedIssue | undefined,
) {
  switch (change.kind) {
    case "priority": {
      return `priority set to ${priorities[change.priority] ?? "none"}`;
    }
    case "priorityAuto": {
      if (issue === undefined) return "priority set to auto";
      const { priority } = resolveIssuePriority(issue, {
        priorityManual: false,
      });
      return `priority set to auto (${priorities[priority] ?? "none"})`;
    }
    case "issueKind": {
      return change.issueKind === null
        ? "kind cleared"
        : `kind set to ${kindLabels[change.issueKind]}`;
    }
    case "urgency": {
      return change.urgency === null
        ? "urgency cleared"
        : `urgency set to ${urgencyLabels[change.urgency]}`;
    }
    case "impact": {
      return change.impact === null
        ? "impact cleared"
        : `impact set to ${impactLabels[change.impact]}`;
    }
    case "effort": {
      return change.effort === null
        ? "effort cleared"
        : `effort set to ${effortLabels[change.effort]}`;
    }
  }
}

export function sizingUpdateInput(change: SizingChange) {
  switch (change.kind) {
    case "priority": {
      return change.priorityManual === undefined
        ? { priority: change.priority }
        : { priority: change.priority, priorityManual: change.priorityManual };
    }
    case "priorityAuto": {
      return { priorityManual: false };
    }
    case "issueKind": {
      return { kind: change.issueKind };
    }
    case "urgency": {
      return { urgency: change.urgency };
    }
    case "impact": {
      return { impact: change.impact };
    }
    case "effort": {
      return { effort: change.effort };
    }
  }
}
