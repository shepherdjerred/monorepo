import type {
  ReasoningPart,
  ToolPart,
} from "@shepherdjerred/iris-protocol/messages";
import { HighlightedCode } from "@shepherdjerred/iris-ui/highlight";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { ChevronRight, Loader2, Maximize2, XCircle } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import {
  formatActivityDuration,
  normalizeToolDisplayName,
  sanitizeToolOutputPreview,
} from "#src/features/chat/format/tool-format.ts";
import {
  parseToolInputDetails,
  ToolInspectorDialog,
} from "#src/features/chat/inspector/tool-inspector-dialog.tsx";
import type { ParsedToolInput } from "#src/features/chat/inspector/tool-inspector-meta.tsx";

const INLINE_CLIP_LINES = 8;

function isToolRunning(state: ToolPart["state"]): boolean {
  return (
    state === "input_streaming" ||
    state === "input_available" ||
    state === "approval_requested" ||
    state === "approval_responded"
  );
}

function isLegacyToolSummary(rawName: string, toolName: string): boolean {
  return (
    rawName === toolName ||
    /^(?:bash|python\s*\(uv\)|typescript\s*\(bun\))\s*:/iu.test(rawName)
  );
}

export function formatToolLabel(
  part: ToolPart,
  running: boolean,
  errored: boolean,
  elapsedSec: number,
): string {
  const rawName = part.summary ?? part.toolName;
  const cleanName = normalizeToolDisplayName(rawName);
  if (part.state === "approval_requested") {
    return `Waiting for approval: ${cleanName}`;
  }
  const duration =
    part.durationMs === undefined
      ? running && elapsedSec >= 1
        ? formatActivityDuration(elapsedSec * 1000)
        : ""
      : formatActivityDuration(part.durationMs);
  const suffix = duration === "" ? "" : ` (${duration})`;
  const legacy = isLegacyToolSummary(cleanName, part.toolName);
  if (running) {
    return legacy ? `Running ${cleanName}${suffix}` : `${cleanName}…${suffix}`;
  }
  if (errored) return `${cleanName} failed${suffix}`;
  return legacy ? `Ran ${cleanName}${suffix}` : `${cleanName}${suffix}`;
}

function countLines(text: string): number {
  return text === "" ? 0 : text.split("\n").length;
}

function InlineToolBlock({
  label,
  code,
  language,
  extraLabel,
  onInspect,
}: {
  readonly label: string;
  readonly code: string;
  readonly language?: string | undefined;
  readonly extraLabel?: string | undefined;
  readonly onInspect: () => void;
}) {
  const lines = countLines(code);
  const isLong = lines > INLINE_CLIP_LINES || code.length > 520;
  const clipped = isLong
    ? code.split("\n").slice(0, INLINE_CLIP_LINES).join("\n")
    : code;
  const lineText = `${String(lines)} ${lines === 1 ? "line" : "lines"}`;

  return (
    <div className="iris-tool-inline-card">
      <div className="iris-tool-inline-head">
        <span className="iris-tool-inline-label">
          {label} · {lineText}
          {extraLabel === undefined ? "" : ` · ${extraLabel}`}
        </span>
        <button
          type="button"
          className="iris-tool-inline-inspect-btn"
          onClick={onInspect}
        >
          <Maximize2 size={11} aria-hidden="true" />
          <span>Inspect</span>
        </button>
      </div>
      <HighlightedCode
        code={clipped}
        language={language}
        className={
          isLong
            ? "iris-tool-pre iris-tool-inline-pre iris-tool-inline-clipped"
            : "iris-tool-pre iris-tool-inline-pre"
        }
      />
      {isLong ? (
        <button
          type="button"
          className="iris-tool-inline-more-btn"
          onClick={onInspect}
        >
          Show all {lineText}
          {extraLabel === undefined ? "" : ` (${extraLabel})`} in modal…
        </button>
      ) : null}
    </div>
  );
}

function ToolSummaryIcon(props: {
  readonly running: boolean;
  readonly errored: boolean;
}) {
  if (props.running)
    return <Loader2 size={13} aria-hidden="true" className="iris-spin" />;
  if (!props.errored) return null;
  return (
    <XCircle size={13} aria-hidden="true" style={{ color: "var(--danger)" }} />
  );
}

const getZeroSeconds = () => 0;
const noop = () => {
  /* idle when tool is not running */
};
const noopElapsedSubscribe = () => noop;

function createElapsedSecondsStore() {
  let startedAt = 0;
  let elapsedSec = 0;
  return {
    subscribe: (onStoreChange: () => void) => {
      startedAt = Date.now();
      elapsedSec = 0;
      const timer = setInterval(() => {
        const next = Math.floor((Date.now() - startedAt) / 1000);
        if (next !== elapsedSec) {
          elapsedSec = next;
          onStoreChange();
        }
      }, 1000);
      return () => {
        clearInterval(timer);
      };
    },
    getSnapshot: () => elapsedSec,
  };
}

function useToolElapsedSeconds(running: boolean): number {
  const [store] = useState(createElapsedSecondsStore);
  return useSyncExternalStore(
    running ? store.subscribe : noopElapsedSubscribe,
    running ? store.getSnapshot : getZeroSeconds,
    getZeroSeconds,
  );
}

function ToolDisclosureBody({
  part,
  inputDetails,
  outputText,
  onInspect,
}: {
  readonly part: ToolPart;
  readonly inputDetails: ParsedToolInput | null;
  readonly outputText: string;
  readonly onInspect: () => void;
}) {
  const inputExtra =
    inputDetails !== null && inputDetails.packages.length > 0
      ? `+${inputDetails.packages.join(", ")}`
      : undefined;
  const outputExtra =
    part.outputBlobRef !== undefined && part.truncatedBytes > 0
      ? `+${String(Math.round(part.truncatedBytes / 1024))} KB more`
      : undefined;

  return (
    <div className="iris-disclosure-body">
      {inputDetails === null ? null : (
        <InlineToolBlock
          label={inputDetails.label}
          code={inputDetails.code}
          language={inputDetails.language}
          extraLabel={inputExtra}
          onInspect={onInspect}
        />
      )}
      {outputText === "" ? null : (
        <InlineToolBlock
          label="Output"
          code={outputText}
          extraLabel={outputExtra}
          onInspect={onInspect}
        />
      )}
      {part.uiErrorText === undefined ? null : (
        <p className="iris-error-banner" style={{ margin: 0 }}>
          {part.uiErrorText}
        </p>
      )}
    </div>
  );
}

export function ToolCallDisclosure({
  sessionId,
  part,
  liveTail,
  messageStreaming,
}: {
  readonly sessionId: string;
  readonly part: ToolPart;
  readonly liveTail: string | undefined;
  readonly messageStreaming: boolean;
}) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const rawRunning = isToolRunning(part.state);
  const running = messageStreaming && rawRunning;
  const errored =
    part.state === "output_error" ||
    part.state === "output_denied" ||
    (!messageStreaming && rawRunning);
  const elapsedSec = useToolElapsedSeconds(running);

  const inputDetails = useMemo(
    () =>
      part.input === undefined
        ? null
        : parseToolInputDetails(part.toolName, part.input),
    [part.input, part.toolName],
  );
  const outputText = sanitizeToolOutputPreview(part.preview ?? liveTail ?? "");

  return (
    <>
      <details className="iris-disclosure">
        <summary>
          <span className="iris-disclosure-summary">
            <ToolSummaryIcon running={running} errored={errored} />
            <span>{formatToolLabel(part, running, errored, elapsedSec)}</span>
            <ChevronRight
              size={13}
              aria-hidden="true"
              className="iris-disclosure-chevron"
            />
          </span>
        </summary>
        <ToolDisclosureBody
          part={part}
          inputDetails={inputDetails}
          outputText={outputText}
          onInspect={() => {
            setInspectorOpen(true);
          }}
        />
      </details>

      {inspectorOpen ? (
        <ToolInspectorDialog
          open={inspectorOpen}
          sessionId={sessionId}
          part={part}
          outputPreview={outputText}
          onClose={() => {
            setInspectorOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

function extractLatestThoughtHeading(text: string): string | null {
  let latest: string | null = null;
  for (const match of text.matchAll(/\*\*([^*\n]{3,80})\*\*/gu)) {
    const candidate = match[1]?.trim();
    if (candidate !== undefined && candidate !== "") latest = candidate;
  }
  if (latest !== null) return latest;
  const firstLine = text
    .split("\n")
    .map((line) => line.replace(/^#+\s*/u, "").trim())
    .find((line) => line.length >= 6);
  if (firstLine === undefined) return null;
  return firstLine.length > 68 ? `${firstLine.slice(0, 65)}…` : firstLine;
}

export function ReasoningDisclosure({
  part,
}: {
  readonly part: ReasoningPart;
}) {
  if (part.text.trim() === "") return null;
  const streaming = part.state === "streaming";
  const headline = extractLatestThoughtHeading(part.text);
  const label = streaming
    ? headline === null
      ? "Thinking…"
      : `Thinking · ${headline}…`
    : headline === null
      ? "Thought process"
      : `Thought process · ${headline}`;

  return (
    <details className="iris-disclosure iris-reasoning-disclosure">
      <summary>
        <span className="iris-disclosure-summary">
          {streaming ? (
            <Loader2 size={13} aria-hidden="true" className="iris-spin" />
          ) : null}
          <span className="iris-reasoning-headline">{label}</span>
          <ChevronRight
            size={13}
            aria-hidden="true"
            className="iris-disclosure-chevron"
          />
        </span>
      </summary>
      <div className="iris-disclosure-body">
        <SafeMarkdown
          keyPrefix={`reason-${part.partId}`}
          content={part.text}
          streaming={streaming}
        />
      </div>
    </details>
  );
}
