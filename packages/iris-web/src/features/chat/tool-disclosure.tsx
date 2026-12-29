import type {
  ReasoningPart,
  ToolPart,
} from "@shepherdjerred/iris-protocol/messages";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import {
  ChevronRight,
  ExternalLink,
  FileText,
  KeyRound,
  Loader2,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  buildPopupApprovalUrl,
  openVaultApprovalPopup,
  safeHttpsUrl,
} from "#src/features/approvals/vault-links.ts";
import {
  formatActivityDuration,
  normalizeToolDisplayName,
  sanitizeToolOutputPreview,
} from "#src/features/chat/format/tool-format.ts";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";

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

const ToolInputPreviewSchema = z.object({
  code: z.string().optional(),
  packages: z.array(z.string()).optional(),
  command: z.string().optional(),
});

function formatToolInputPreview(input: unknown): string {
  const parsed = ToolInputPreviewSchema.safeParse(input);
  if (parsed.success) {
    if (parsed.data.code !== undefined) {
      const pkgs = parsed.data.packages ?? [];
      const header = pkgs.length > 0 ? `# packages: ${pkgs.join(", ")}\n` : "";
      return `${header}${parsed.data.code}`;
    }
    if (parsed.data.command !== undefined) {
      return parsed.data.command;
    }
  }
  return JSON.stringify(input, null, 2);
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
  const { openWorkbench } = useWorkbench();
  const [elapsedSec, setElapsedSec] = useState(0);
  const rawRunning = isToolRunning(part.state);
  const running = messageStreaming && rawRunning;
  const errored =
    part.state === "output_error" ||
    part.state === "output_denied" ||
    (!messageStreaming && rawRunning);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [running]);

  const outputText = sanitizeToolOutputPreview(part.preview ?? liveTail ?? "");
  const safePasskeyUrl =
    part.state === "approval_requested"
      ? safeHttpsUrl(part.externalApprovalUrl)
      : null;

  return (
    <details className="iris-disclosure" open={safePasskeyUrl !== null}>
      <summary>
        <span className="iris-disclosure-summary">
          {running ? (
            <Loader2 size={13} aria-hidden="true" className="iris-spin" />
          ) : errored ? (
            <XCircle
              size={13}
              aria-hidden="true"
              style={{ color: "var(--danger)" }}
            />
          ) : null}
          <span>{formatToolLabel(part, running, errored, elapsedSec)}</span>
          <ChevronRight
            size={13}
            aria-hidden="true"
            className="iris-disclosure-chevron"
          />
        </span>
      </summary>
      <div className="iris-disclosure-body">
        {safePasskeyUrl === null ? null : (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              flexWrap: "wrap",
            }}
          >
            <a
              href={buildPopupApprovalUrl(safePasskeyUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="iris-btn iris-btn-primary iris-btn-sm"
              onClick={(event) => {
                if (openVaultApprovalPopup(safePasskeyUrl)) {
                  event.preventDefault();
                }
              }}
            >
              <KeyRound size={13} aria-hidden="true" />
              Approve with Passkey
              <ExternalLink size={12} aria-hidden="true" />
            </a>
            <span className="iris-message-meta">
              Waiting for Touch ID / Face ID confirmation in Iris Vault
            </span>
          </div>
        )}
        {part.input === undefined ? null : (
          <pre className="iris-tool-pre">
            {formatToolInputPreview(part.input)}
          </pre>
        )}
        {outputText === "" ? null : (
          <pre className="iris-tool-pre">{outputText}</pre>
        )}
        {part.uiErrorText === undefined ? null : (
          <p className="iris-error-banner" style={{ margin: 0 }}>
            {part.uiErrorText}
          </p>
        )}
        {part.outputBlobRef === undefined ? null : (
          <div>
            <button
              type="button"
              className="iris-btn iris-btn-sm"
              onClick={() => {
                const blobRef = part.outputBlobRef;
                if (blobRef === undefined) return;
                openWorkbench({
                  kind: "tool_log",
                  sessionId,
                  blobRef,
                  title: part.summary ?? part.toolName,
                  truncatedBytes: part.truncatedBytes,
                });
              }}
            >
              <FileText size={13} aria-hidden="true" />
              View full log ({String(part.truncatedBytes)} extra bytes)
            </button>
          </div>
        )}
      </div>
    </details>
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
