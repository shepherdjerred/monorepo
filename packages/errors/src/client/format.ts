import type { Severity } from "@shepherdjerred/console-ui";
import {
  DEFAULT_TRACKER_BASE_URL,
  type IssueListItem,
  type IssueState,
} from "#shared/contract.ts";
import type { StackFrameView } from "#shared/event-contract.ts";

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
