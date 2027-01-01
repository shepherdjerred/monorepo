import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { AlertCircle, ChevronRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  countUnresolvedFailedToolParts,
  formatActivitySummary,
  formatLiveActivityLabel,
  resolveActivityDurationMs,
  type ActivityPart,
} from "#src/features/chat/format/activity-format.ts";
import { formatActivityDuration } from "#src/features/chat/format/tool-format.ts";
import {
  ReasoningDisclosure,
  ToolCallDisclosure,
} from "#src/features/chat/inspector/tool-disclosure.tsx";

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
  recoveredLater = false,
  messageCreatedAt,
  fallbackDurationMs,
}: {
  readonly sessionId: string;
  readonly parts: readonly ActivityPart[];
  readonly liveToolTail: Readonly<Record<string, string>>;
  readonly isStreaming: boolean;
  readonly isTrailing: boolean;
  readonly recoveredLater?: boolean;
  readonly messageCreatedAt: string;
  readonly fallbackDurationMs: number | undefined;
}) {
  const isLive = isStreaming && isTrailing;
  const hasApprovalRequested = parts.some(
    (part) => part.type === "tool" && part.state === "approval_requested",
  );
  const failedCount = countUnresolvedFailedToolParts(parts, recoveredLater);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useTimelineOpenSync(detailsRef, isLive, hasApprovalRequested);
  const elapsedMs = useLiveElapsedMs(isLive, messageCreatedAt);

  const resolvedDurationMs = resolveActivityDurationMs(
    parts,
    fallbackDurationMs,
  );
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
