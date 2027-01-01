import type { ToolPart } from "@shepherdjerred/iris-protocol/messages";
import { WrapText } from "lucide-react";
import { formatActivityDuration } from "#src/features/chat/format/tool-format.ts";

export type ParsedToolInput = {
  readonly code: string;
  readonly language: string;
  readonly label: string;
  readonly cwd: string | undefined;
  readonly packages: readonly string[];
};

export type InspectorTab = "both" | "input" | "output";

function resolveStatusInfo(part: ToolPart): {
  readonly label: string;
  readonly isError: boolean;
} {
  switch (part.state) {
    case "output_error":
      return {
        label:
          part.exitCode === undefined
            ? "Failed"
            : `Exited ${String(part.exitCode)}`,
        isError: true,
      };
    case "output_denied":
      return { label: "Denied", isError: true };
    case "output_available":
      return { label: "Succeeded", isError: false };
    case "approval_requested":
    case "approval_responded":
      return { label: "Waiting approval", isError: false };
    case "input_streaming":
    case "input_available":
      return { label: "Running", isError: false };
  }
}

export function ToolInspectorMetaBar({
  part,
  inputDetails,
  showTabs,
  tab,
  wrap,
  onSelectTab,
  onToggleWrap,
}: {
  readonly part: ToolPart;
  readonly inputDetails: ParsedToolInput | null;
  readonly showTabs: boolean;
  readonly tab: InspectorTab;
  readonly wrap: boolean;
  readonly onSelectTab: (tab: InspectorTab) => void;
  readonly onToggleWrap: () => void;
}) {
  const status = resolveStatusInfo(part);
  return (
    <div className="iris-tool-modal-meta">
      <span className="iris-pill">{inputDetails?.label ?? part.toolName}</span>
      <span
        className={status.isError ? "iris-pill iris-pill-warn" : "iris-pill"}
        data-tone={status.isError ? "danger" : "ok"}
      >
        {status.label}
      </span>
      {part.durationMs === undefined ? null : (
        <span className="iris-pill">
          {formatActivityDuration(part.durationMs)}
        </span>
      )}
      {inputDetails?.cwd === undefined ? null : (
        <code className="iris-inline-code">{inputDetails.cwd}</code>
      )}
      {inputDetails?.packages.map((pkg) => (
        <span key={pkg} className="iris-pill">
          +{pkg}
        </span>
      ))}
      <div className="iris-tool-modal-controls">
        {showTabs ? (
          <div
            className="iris-context-tabs iris-wb-seg"
            role="tablist"
            aria-label="Tool inspector view"
          >
            {(["both", "input", "output"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className="iris-context-tab"
                onClick={() => {
                  onSelectTab(t);
                }}
              >
                {t === "both" ? "Both" : t === "input" ? "Input" : "Output"}
              </button>
            ))}
          </div>
        ) : null}
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          aria-pressed={wrap}
          onClick={onToggleWrap}
        >
          <WrapText size={13} aria-hidden="true" />
          {wrap ? "Wrap" : "No wrap"}
        </button>
      </div>
    </div>
  );
}
