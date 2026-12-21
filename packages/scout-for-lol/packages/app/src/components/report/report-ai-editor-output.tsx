import type {
  ReportAiFinalDraft,
  ReportAiPreviewSummary,
  ReportAiStreamEvent,
} from "@scout-for-lol/data";
import { track } from "#src/lib/analytics.ts";
import { ReportQueryViewer } from "#src/components/report/report-query-viewer.tsx";
import { ReportResultTable } from "#src/components/report/report-result-table.tsx";

export type ProgressItem = {
  id: string;
  label: string;
  tone: "default" | "success" | "error";
};

export function nullableTrimmed(value: string): string | null {
  return value.trim().length === 0 ? null : value;
}

export function appendProgressItem(
  prev: ProgressItem[],
  label: string,
  tone: ProgressItem["tone"],
): ProgressItem[] {
  return [...prev, { id: globalThis.crypto.randomUUID(), label, tone }].slice(
    -12,
  );
}

export type ReportAiStreamHandlers = {
  appendProgress: (label: string, tone: ProgressItem["tone"]) => void;
  setPreview: (preview: ReportAiPreviewSummary) => void;
  appendDraftText: (text: string) => void;
  setFinalDraft: (draft: ReportAiFinalDraft) => void;
  setError: (message: string) => void;
  onFinalDraft: () => void;
};

export function applyReportAiStreamEvent(
  event: ReportAiStreamEvent,
  handlers: ReportAiStreamHandlers,
): void {
  switch (event.type) {
    case "started": {
      handlers.appendProgress("AI edit started.", "default");
      break;
    }
    case "step_started":
    case "tool_call": {
      handlers.appendProgress(event.message, "default");
      break;
    }
    case "tool_result": {
      handlers.appendProgress(event.message, event.ok ? "success" : "error");
      break;
    }
    case "preview": {
      handlers.setPreview(event.preview);
      handlers.appendProgress("Preview loaded.", "success");
      break;
    }
    case "draft_delta": {
      handlers.appendDraftText(event.text);
      break;
    }
    case "final": {
      handlers.setFinalDraft(event.draft);
      handlers.appendProgress("Draft ready.", "success");
      handlers.onFinalDraft();
      break;
    }
    case "error": {
      handlers.setError(event.message);
      handlers.appendProgress(event.message, "error");
      track("ai_edit_error", { reason: "server" });
      break;
    }
    case "done": {
      break;
    }
  }
}

function progressClassName(tone: ProgressItem["tone"]): string {
  if (tone === "success") {
    return "text-xs text-[var(--scout-color-success)]";
  }
  return tone === "error"
    ? "text-xs text-scout-danger"
    : "text-xs text-scout-subtle";
}

export function ReportAiProgressList(props: {
  progress: readonly ProgressItem[];
}) {
  if (props.progress.length === 0) {
    return null;
  }
  return (
    <div className="space-y-1 rounded-md border border-border p-3">
      {props.progress.map((item) => (
        <p key={item.id} className={progressClassName(item.tone)}>
          {item.label}
        </p>
      ))}
    </div>
  );
}

export function ReportAiDraftOutput(props: {
  preview: ReportAiPreviewSummary | null;
  draftText: string;
  finalDraft: ReportAiFinalDraft | null;
  showQuery: boolean;
  error: string | null;
}) {
  const { preview, draftText, finalDraft, showQuery, error } = props;
  return (
    <>
      {preview !== null && (
        <div className="space-y-2">
          <p className="text-xs font-medium">Draft preview</p>
          <ReportResultTable columns={preview.columns} rows={preview.rows} />
          <p className="text-xs text-scout-subtle">
            Results: {preview.rows.length.toString()}
          </p>
        </div>
      )}

      {draftText.length > 0 && finalDraft === null && (
        <pre className="max-h-[160px] overflow-auto whitespace-pre-wrap rounded-md bg-scout-hover/50 p-3 text-xs">
          {draftText}
        </pre>
      )}

      {finalDraft !== null && (
        <div className="space-y-2 rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">{finalDraft.title}</p>
            {finalDraft.description !== null && (
              <p className="text-xs text-scout-subtle">
                {finalDraft.description}
              </p>
            )}
          </div>
          {showQuery && <ReportQueryViewer queryText={finalDraft.queryText} />}
          <p className="text-xs text-scout-subtle">{finalDraft.explanation}</p>
          {finalDraft.warnings.length > 0 && (
            <ul className="space-y-1 text-xs text-scout-subtle">
              {finalDraft.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {error !== null && <p className="text-sm text-scout-danger">{error}</p>}
    </>
  );
}
