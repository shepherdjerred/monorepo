import type {
  FilePart,
  MessagePart,
  ReasoningPart,
  TextPart,
  ToolPart,
  UiWidgetPart,
} from "@shepherdjerred/iris-protocol/messages";
import {
  formatActivityDuration,
  normalizeToolDisplayName,
} from "#src/features/chat/format/tool-format.ts";

export type ActivityPart = ReasoningPart | ToolPart;
type ContentPart = TextPart | FilePart | UiWidgetPart;

type MessageSegment =
  | {
      readonly kind: "activity";
      readonly key: string;
      readonly parts: readonly ActivityPart[];
    }
  | {
      readonly kind: "content";
      readonly key: string;
      readonly part: ContentPart;
    };

function toActivityPart(part: MessagePart): ActivityPart | null {
  if (part.type === "tool") return part;
  if (part.type === "reasoning") {
    return part.text.trim() !== "" || part.state === "streaming" ? part : null;
  }
  return null;
}

function toContentPart(part: MessagePart): ContentPart | null {
  if (part.type === "file" || part.type === "ui_widget") return part;
  return part.type === "text" && part.text.trim() !== "" ? part : null;
}

export function partitionMessageParts(
  parts: readonly MessagePart[],
): readonly MessageSegment[] {
  const segments: MessageSegment[] = [];
  let pendingActivity: ActivityPart[] = [];
  let activityKey = "";

  const flushActivity = () => {
    if (pendingActivity.length === 0) return;
    segments.push({
      kind: "activity",
      key: `activity-${activityKey}`,
      parts: pendingActivity,
    });
    pendingActivity = [];
    activityKey = "";
  };

  for (const part of parts) {
    const activity = toActivityPart(part);
    if (activity !== null) {
      if (activityKey === "") activityKey = activity.partId;
      pendingActivity.push(activity);
      continue;
    }
    const content = toContentPart(part);
    if (content !== null) {
      flushActivity();
      segments.push({ kind: "content", key: content.partId, part: content });
    }
  }

  flushActivity();
  return segments;
}

export function extractThoughtHeadline(text: string): string | null {
  const boldMatches = [...text.matchAll(/\*\*([^*\n]{3,80})\*\*/gu)]
    .map((m) => m[1]?.trim() ?? "")
    .filter((candidate) => candidate !== "");
  const lastBold = boldMatches.at(-1);
  if (lastBold !== undefined) return lastBold;

  for (const rawLine of text.split("\n")) {
    const cleaned = rawLine.replace(/^#+\s*/u, "").trim();
    if (cleaned.length >= 6) {
      return cleaned.length > 68 ? `${cleaned.slice(0, 65)}…` : cleaned;
    }
  }
  return null;
}

function cleanToolSummary(part: ToolPart): string {
  return normalizeToolDisplayName(part.summary ?? part.toolName);
}

export function formatActivitySummary(
  parts: readonly ActivityPart[],
  durationMs?: number | null,
): string {
  const hasTools = parts.some((part) => part.type === "tool");
  if (!hasTools && parts.length === 1 && parts[0]?.type === "reasoning") {
    const headline = extractThoughtHeadline(parts[0].text);
    return headline === null
      ? "Thought process"
      : `Thought process · ${headline}`;
  }

  const count = parts.length;
  const stepLabel = count === 1 ? "1 step" : `${String(count)} steps`;
  if (durationMs !== undefined && durationMs !== null && durationMs > 0) {
    return `Worked for ${formatActivityDuration(durationMs)} · ${stepLabel}`;
  }
  return `Worked · ${stepLabel}`;
}

function isToolInFlight(state: ToolPart["state"]): boolean {
  return (
    state === "input_streaming" ||
    state === "input_available" ||
    state === "approval_requested" ||
    state === "approval_responded"
  );
}

function formatRunningToolLabel(part: ToolPart): string {
  const clean = cleanToolSummary(part);
  if (part.state === "approval_requested") {
    return `Waiting for approval: ${clean}`;
  }
  return /^(?:bash|python|typescript|web_search)/iu.test(clean)
    ? `Running ${clean}…`
    : `${clean}…`;
}

function findInFlightTool(parts: readonly ActivityPart[]): ToolPart | null {
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i];
    if (part?.type === "tool" && isToolInFlight(part.state)) return part;
  }
  return null;
}

function findLatestReasoning(
  parts: readonly ActivityPart[],
): ReasoningPart | null {
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i];
    if (part?.type === "reasoning") return part;
  }
  return null;
}

export function formatLiveActivityLabel(
  parts: readonly ActivityPart[],
): string {
  const runningTool = findInFlightTool(parts);
  if (runningTool !== null) return formatRunningToolLabel(runningTool);

  const latestReasoning = findLatestReasoning(parts);
  if (latestReasoning !== null) {
    const headline = extractThoughtHeadline(latestReasoning.text);
    return headline === null ? "Thinking…" : `Thinking · ${headline}`;
  }

  const lastPart = parts.at(-1);
  return lastPart?.type === "tool"
    ? `${cleanToolSummary(lastPart)}…`
    : "Working…";
}

export function countUnresolvedFailedToolParts(
  parts: readonly ActivityPart[],
  recoveredLater = false,
): number {
  if (recoveredLater) return 0;
  let lastSuccessIdx = -1;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i];
    if (part?.type === "tool" && part.state === "output_available") {
      lastSuccessIdx = i;
      break;
    }
  }
  let count = 0;
  for (let i = lastSuccessIdx + 1; i < parts.length; i += 1) {
    const part = parts[i];
    if (
      part?.type === "tool" &&
      (part.state === "output_error" || part.state === "output_denied")
    ) {
      count += 1;
    }
  }
  return count;
}

function sumToolDurationMs(parts: readonly ActivityPart[]): number {
  let total = 0;
  for (const part of parts) {
    if (part.type === "tool" && part.durationMs !== undefined) {
      total += part.durationMs;
    }
  }
  return total;
}

export function resolveActivityDurationMs(
  parts: readonly ActivityPart[],
  fallbackDurationMs: number | undefined,
): number | null {
  const toolMs = sumToolDurationMs(parts);
  if (toolMs > 0) return toolMs;
  if (fallbackDurationMs !== undefined && fallbackDurationMs > 0) {
    return fallbackDurationMs;
  }
  return null;
}
