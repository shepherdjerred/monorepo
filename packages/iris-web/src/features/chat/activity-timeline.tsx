import type {
  FilePart,
  MessagePart,
  ReasoningPart,
  TextPart,
  ToolPart,
  UiWidgetPart,
} from "@shepherdjerred/iris-protocol/messages";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { AlertCircle, ChevronRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  formatActivityDuration,
  normalizeToolDisplayName,
} from "#src/features/chat/format/tool-format.ts";
import {
  ReasoningDisclosure,
  ToolCallDisclosure,
} from "#src/features/chat/tool-disclosure.tsx";

export type ActivityPart = ReasoningPart | ToolPart;
export type ContentPart = TextPart | FilePart | UiWidgetPart;

export type MessageSegment =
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

function countFailedToolParts(parts: readonly ActivityPart[]): number {
  let count = 0;
  for (const part of parts) {
    if (
      part.type === "tool" &&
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

function useTimelineOpenSync(
  detailsRef: RefObject<HTMLDetailsElement | null>,
  isLive: boolean,
  hasApprovalRequested: boolean,
): void {
  const mountedRef = useRef(false);
  const prevLiveRef = useRef(isLive);
  const prevApprovalRef = useRef(hasApprovalRequested);

  useEffect(() => {
    const details = detailsRef.current;
    if (details === null) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (isLive || hasApprovalRequested) details.open = true;
    } else if (
      (hasApprovalRequested && !prevApprovalRef.current) ||
      (isLive && !prevLiveRef.current)
    ) {
      details.open = true;
    } else if (!isLive && !hasApprovalRequested && prevLiveRef.current) {
      details.open = false;
    }
    prevLiveRef.current = isLive;
    prevApprovalRef.current = hasApprovalRequested;
  }, [detailsRef, isLive, hasApprovalRequested]);
}

function useLiveElapsedMs(isLive: boolean, messageCreatedAt: string): number {
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (!isLive) return;
    const parsedCreated = Date.parse(messageCreatedAt);
    const startTime = Number.isNaN(parsedCreated)
      ? Date.now()
      : Math.min(Date.now(), parsedCreated);
    const tick = () => {
      setElapsedMs(Math.max(0, Date.now() - startTime));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [isLive, messageCreatedAt]);
  return elapsedMs;
}

function resolveDurationMs(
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

function ActivitySummaryHeader({
  isLive,
  failedCount,
  label,
  stepText,
  elapsedMs,
}: {
  readonly isLive: boolean;
  readonly failedCount: number;
  readonly label: string;
  readonly stepText: string;
  readonly elapsedMs: number;
}) {
  return (
    <summary className="iris-activity-summary">
      <span className="iris-activity-summary-main">
        {isLive ? (
          <Loader2
            size={13}
            aria-hidden="true"
            className="iris-spin iris-activity-spinner"
          />
        ) : failedCount > 0 ? (
          <AlertCircle
            size={13}
            aria-hidden="true"
            className="iris-activity-err-icon"
          />
        ) : null}
        <span className="iris-activity-label">{label}</span>
        {isLive ? (
          <span className="iris-activity-live-meta">
            · {stepText}
            {elapsedMs >= 1000 ? ` · ${formatActivityDuration(elapsedMs)}` : ""}
          </span>
        ) : failedCount > 0 ? (
          <span className="iris-timeline-failed-chip">
            {String(failedCount)} failed
          </span>
        ) : null}
        <ChevronRight
          size={13}
          aria-hidden="true"
          className="iris-disclosure-chevron"
        />
      </span>
    </summary>
  );
}

export function ActivityTimeline({
  sessionId,
  parts,
  liveToolTail,
  isStreaming,
  isTrailing,
  messageCreatedAt,
  fallbackDurationMs,
}: {
  readonly sessionId: string;
  readonly parts: readonly ActivityPart[];
  readonly liveToolTail: Readonly<Record<string, string>>;
  readonly isStreaming: boolean;
  readonly isTrailing: boolean;
  readonly messageCreatedAt: string;
  readonly fallbackDurationMs: number | undefined;
}) {
  const isLive = isStreaming && isTrailing;
  const hasApprovalRequested = parts.some(
    (part) => part.type === "tool" && part.state === "approval_requested",
  );
  const failedCount = countFailedToolParts(parts);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useTimelineOpenSync(detailsRef, isLive, hasApprovalRequested);
  const elapsedMs = useLiveElapsedMs(isLive, messageCreatedAt);

  const resolvedDurationMs = resolveDurationMs(parts, fallbackDurationMs);
  const stepCount = parts.length;
  const stepText = stepCount === 1 ? "1 step" : `${String(stepCount)} steps`;
  const label = isLive
    ? formatLiveActivityLabel(parts)
    : formatActivitySummary(parts, resolvedDurationMs);
  const firstPart = parts[0];
  const singleReasoning =
    parts.length === 1 && firstPart?.type === "reasoning" ? firstPart : null;

  return (
    <details
      ref={detailsRef}
      className="iris-activity-timeline"
      data-live={isLive ? "true" : "false"}
      open={hasApprovalRequested ? true : undefined}
    >
      <ActivitySummaryHeader
        isLive={isLive}
        failedCount={failedCount}
        label={label}
        stepText={stepText}
        elapsedMs={elapsedMs}
      />

      {singleReasoning === null ? (
        <div className="iris-activity-stepper">
          {parts.map((part) => (
            <div
              key={part.partId}
              className="iris-activity-step"
              data-kind={part.type}
            >
              {part.type === "reasoning" ? (
                <ReasoningDisclosure part={part} />
              ) : (
                <ToolCallDisclosure
                  sessionId={sessionId}
                  part={part}
                  liveTail={liveToolTail[part.toolCallId]}
                  messageStreaming={isStreaming}
                />
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="iris-disclosure-body">
          <SafeMarkdown
            keyPrefix={`reason-${singleReasoning.partId}`}
            content={singleReasoning.text}
            streaming={singleReasoning.state === "streaming"}
          />
        </div>
      )}
    </details>
  );
}
