import { Camera, Trash2 } from "lucide-react";
import type { PinNoteSummary } from "#domain/annotations.ts";
import type { IssueKind, TraceBundle, Urgency } from "#domain/schemas.ts";

export type ComposerValues = {
  readonly title: string;
  readonly comment: string;
  readonly kind: IssueKind;
  readonly urgency: Urgency | null;
  readonly projectSlug: string | null;
  readonly includeScreenshot: boolean;
  readonly includeConsole: boolean;
  readonly includeNetwork: boolean;
  readonly includePageContext: boolean;
};

function buildTracePreviewText(
  trace: TraceBundle,
  consoleErrors: number,
  failedRequests: number,
): string {
  const lines: string[] = [`URL: ${trace.page.url}`];
  if (trace.page.clickedElement !== undefined) {
    lines.push(`Element: ${trace.page.clickedElement.selector}`);
  }
  lines.push(
    `Console: ${String(trace.console.length)} entries (${String(consoleErrors)} errors)`,
  );
  for (const entry of trace.console.slice(-5)) {
    lines.push(`  [${entry.level}] ${entry.message}`);
  }
  lines.push(
    `Network: ${String(trace.network.length)} requests (${String(failedRequests)} failed)`,
  );
  for (const entry of trace.network.filter((item) => item.failed).slice(-5)) {
    lines.push(
      `  [${entry.method} ${String(entry.statusCode ?? entry.error ?? "ERR")}] ${entry.url}`,
    );
  }
  return lines.join("\n");
}

function focusPinInput(input: HTMLInputElement | null): void {
  if (input !== null && input.dataset["bfFocused"] !== "1") {
    input.dataset["bfFocused"] = "1";
    input.focus();
  }
}

export function PinNotesSection({
  pins,
  focusedPinId,
  onUpdatePinNote,
  onDeletePin,
}: {
  readonly pins: readonly PinNoteSummary[];
  readonly focusedPinId: string | null;
  readonly onUpdatePinNote: (id: string, note: string) => void;
  readonly onDeletePin: (id: string) => void;
}): React.JSX.Element {
  return (
    <div className="bf-pin-list">
      <span className="bf-pin-list-head">
        Screenshot pin notes ({pins.length})
      </span>
      {pins.map((pin) => (
        <div key={pin.id} className="bf-pin-row">
          <span
            className="bf-pin-badge"
            style={{ background: pin.color }}
            aria-hidden="true"
          >
            {pin.number}
          </span>
          <input
            ref={focusedPinId === pin.id ? focusPinInput : undefined}
            className="bf-input"
            type="text"
            aria-label={`Pin ${String(pin.number)} note`}
            placeholder={`Note for pin #${String(pin.number)}…`}
            value={pin.note}
            onChange={(event) => {
              onUpdatePinNote(pin.id, event.target.value);
            }}
          />
          <button
            type="button"
            className="bf-tool-btn"
            aria-label={`Delete pin ${String(pin.number)}`}
            onClick={() => {
              onDeletePin(pin.id);
            }}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function DiagnosticsSection({
  values,
  onChange,
  hasScreenshot,
  trace,
  onRequestScreenshot,
}: {
  readonly values: ComposerValues;
  readonly onChange: (next: ComposerValues) => void;
  readonly hasScreenshot: boolean;
  readonly trace: TraceBundle;
  readonly onRequestScreenshot?: () => void;
}): React.JSX.Element {
  const consoleErrors = trace.console.filter(
    (entry) =>
      entry.level === "error" ||
      entry.level === "exception" ||
      entry.level === "rejection",
  ).length;
  const failedRequests = trace.network.filter((entry) => entry.failed).length;

  return (
    <div className="bf-trace-box">
      {hasScreenshot ? (
        <div className="bf-check-row">
          <label>
            <input
              type="checkbox"
              checked={values.includeScreenshot}
              onChange={(event) => {
                onChange({
                  ...values,
                  includeScreenshot: event.target.checked,
                });
              }}
            />
            <span>Annotated screenshot (PNG)</span>
          </label>
        </div>
      ) : (
        onRequestScreenshot !== undefined && (
          <button
            type="button"
            className="bf-btn"
            onClick={onRequestScreenshot}
          >
            <Camera size={13} aria-hidden="true" />
            Attach visible screenshot
          </button>
        )
      )}

      <div className="bf-check-row">
        <label>
          <input
            type="checkbox"
            checked={values.includeConsole}
            onChange={(event) => {
              onChange({
                ...values,
                includeConsole: event.target.checked,
              });
            }}
          />
          <span>
            Console logs ({trace.console.length}
            {consoleErrors > 0 ? ` · ${String(consoleErrors)} errors` : ""})
          </span>
        </label>
      </div>

      <div className="bf-check-row">
        <label>
          <input
            type="checkbox"
            checked={values.includeNetwork}
            onChange={(event) => {
              onChange({
                ...values,
                includeNetwork: event.target.checked,
              });
            }}
          />
          <span>
            Network logs ({trace.network.length}
            {failedRequests > 0 ? ` · ${String(failedRequests)} failed` : ""})
          </span>
        </label>
      </div>

      <div className="bf-check-row">
        <label>
          <input
            type="checkbox"
            checked={values.includePageContext}
            onChange={(event) => {
              onChange({
                ...values,
                includePageContext: event.target.checked,
              });
            }}
          />
          <span>Page &amp; clicked element context</span>
        </label>
      </div>

      <details className="bf-trace-details">
        <summary>Inspect redacted diagnostics preview</summary>
        <pre className="bf-trace-pre">
          {buildTracePreviewText(trace, consoleErrors, failedRequests)}
        </pre>
      </details>
    </div>
  );
}
