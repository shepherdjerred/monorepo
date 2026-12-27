import type { Severity } from "@shepherdjerred/console-ui";
import {
  DEFAULT_TRACKER_BASE_URL,
  type EventDetail,
  type EventListItem,
  type IssueFilterTab,
  type IssueListItem,
  type IssueState,
} from "#shared/contract.ts";
import type { StackFrameView } from "#shared/event-contract.ts";

function issueRef(issue: Pick<IssueListItem, "id" | "identifier">): string {
  return issue.identifier ?? issue.id;
}

function issueCliCommand(
  issue: Pick<IssueListItem, "id" | "identifier">,
): string {
  return `toolkit errors show ${issueRef(issue)}`;
}

function issueStateVerb(state: IssueState): string {
  switch (state) {
    case "RESOLVED":
      return "Resolved";
    case "RESOLVED_NEXT_RELEASE":
      return "Resolved in next release";
    case "MUTED":
      return "Muted";
    case "OPEN":
      return "Reopened";
  }
}

function triageToastTitle(
  state: IssueState,
  issues: readonly Pick<IssueListItem, "id" | "identifier">[],
): string {
  const verb = issueStateVerb(state);
  const [only] = issues;
  return only !== undefined && issues.length === 1
    ? `${verb} ${issueRef(only)}`
    : `${verb} ${String(issues.length)} issues`;
}

function issueMatchesTab(
  state: IssueState,
  regressedCount: number,
  tab: IssueFilterTab,
): boolean {
  switch (tab) {
    case "all":
      return true;
    case "unresolved":
      return state === "OPEN";
    case "regressed":
      return state === "OPEN" && regressedCount > 0;
    case "muted":
      return state === "MUTED";
    case "resolved":
      return state === "RESOLVED" || state === "RESOLVED_NEXT_RELEASE";
  }
}

function nextResolveState(targets: readonly IssueListItem[]): IssueState {
  const allResolved = targets.every(
    (issue) =>
      issue.state === "RESOLVED" || issue.state === "RESOLVED_NEXT_RELEASE",
  );
  return allResolved && targets.length > 0 ? "OPEN" : "RESOLVED";
}

function nextMuteState(targets: readonly IssueListItem[]): IssueState {
  return targets.length > 0 && targets.every((issue) => issue.state === "MUTED")
    ? "OPEN"
    : "MUTED";
}

function adjacentEvents(
  issueId: string,
  activeEvent: EventDetail | null,
  events: readonly EventListItem[],
) {
  if (activeEvent === null) {
    return { isLatest: true, newerHref: null, olderHref: null };
  }
  const activeIndex = events.findIndex((item) => item.id === activeEvent.id);
  const newerEvent = activeIndex > 0 ? (events[activeIndex - 1] ?? null) : null;
  const olderEvent =
    activeIndex !== -1 && activeIndex < events.length - 1
      ? (events[activeIndex + 1] ?? null)
      : null;
  const encodedIssue = encodeURIComponent(issueId);
  return {
    isLatest: activeIndex <= 0,
    newerHref:
      newerEvent === null
        ? null
        : activeIndex === 1
          ? `/issues/${encodedIssue}`
          : `/issues/${encodedIssue}/events/${encodeURIComponent(newerEvent.id)}`,
    olderHref:
      olderEvent === null
        ? null
        : `/issues/${encodedIssue}/events/${encodeURIComponent(olderEvent.id)}`,
  };
}

export const issueTriage = {
  ref: issueRef,
  cliCommand: issueCliCommand,
  toastTitle: triageToastTitle,
  matchesTab: issueMatchesTab,
  nextResolveState,
  nextMuteState,
  adjacentEvents,
} as const;

export function issueSeverity(
  issue: Pick<IssueListItem, "state" | "regressedCount" | "level">,
): Severity {
  if (issue.state === "MUTED") {
    return "unknown";
  }
  if (issue.state === "RESOLVED" || issue.state === "RESOLVED_NEXT_RELEASE") {
    return "ok";
  }
  if (
    issue.regressedCount > 0 ||
    issue.level === "fatal" ||
    issue.level === "error"
  ) {
    return "error";
  }
  return issue.level === "warning" ? "warning" : "info";
}

export function issueStateLabel(state: IssueState): string {
  switch (state) {
    case "OPEN":
      return "Unresolved";
    case "RESOLVED":
      return "Resolved";
    case "RESOLVED_NEXT_RELEASE":
      return "Next release";
    case "MUTED":
      return "Muted";
  }
}

export function issueGlyphLabel(
  issue: Pick<IssueListItem, "state" | "regressedCount" | "level">,
): string {
  if (issue.state === "MUTED") {
    return "Muted";
  }
  if (issue.state === "RESOLVED") {
    return "Resolved";
  }
  if (issue.state === "RESOLVED_NEXT_RELEASE") {
    return "Resolved in next release";
  }
  if (issue.regressedCount > 0) {
    return "Regressed";
  }
  if (issue.level === "fatal") {
    return "Fatal";
  }
  if (issue.level === "warning") {
    return "Warning";
  }
  return issue.level === "error" ? "Error" : "Info";
}

export function trackerIssueUrl(identifier: string): string {
  return `${DEFAULT_TRACKER_BASE_URL}/issues/${encodeURIComponent(identifier)}`;
}

export type GroupedStackFrame =
  | {
      readonly kind: "app";
      readonly frame: StackFrameView;
      readonly index: number;
    }
  | {
      readonly kind: "vendor";
      readonly frames: readonly StackFrameView[];
      readonly startIndex: number;
    };

export function groupStackFrames(
  frames: readonly StackFrameView[],
): readonly GroupedStackFrame[] {
  const groups: GroupedStackFrame[] = [];
  let vendorBuffer: StackFrameView[] = [];
  let vendorStart = 0;

  const flushVendor = (): void => {
    if (vendorBuffer.length > 0) {
      groups.push({
        kind: "vendor",
        frames: vendorBuffer,
        startIndex: vendorStart,
      });
      vendorBuffer = [];
    }
  };

  for (const [index, frame] of frames.entries()) {
    if (frame.inApp) {
      flushVendor();
      groups.push({ kind: "app", frame, index });
    } else {
      if (vendorBuffer.length === 0) {
        vendorStart = index;
      }
      vendorBuffer.push(frame);
    }
  }
  flushVendor();
  return groups;
}
