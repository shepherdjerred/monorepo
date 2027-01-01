import { useCallback, useState } from "react";
import {
  Camera,
  Crop,
  Download,
  ExternalLink,
  MessageSquarePlus,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import { z } from "zod";
import { formatIssueMarkdown } from "#domain/markdown.ts";
import type {
  CaptureMode,
  FeedbackDraft,
  RecentSubmission,
} from "#domain/schemas.ts";
import { dataUrlToBlob, exportLocalBundle } from "#shared/local-export.ts";
import {
  ExtensionStateSnapshotSchema,
  SubmitResultSchema,
  type ExtensionStateSnapshot,
} from "#shared/messages.ts";

const TriggerResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
});

function exportDraftLocally(draft: FeedbackDraft): void {
  const markdown = formatIssueMarkdown({
    comment: draft.comment,
    annotations: draft.annotations,
    trace: draft.trace,
    includePageContext: draft.includePageContext,
    includeConsole: draft.includeConsole,
    includeNetwork: draft.includeNetwork,
  });
  const pngBlob =
    draft.includeScreenshot && draft.screenshotDataUrl !== undefined
      ? dataUrlToBlob(draft.screenshotDataUrl)
      : undefined;
  exportLocalBundle({
    slug: draft.projectSlug ?? "feedback",
    markdown,
    trace: draft.trace,
    ...(pngBlob === undefined ? {} : { pngBlob }),
  });
}

export async function fetchExtensionState(): Promise<ExtensionStateSnapshot | null> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: "bf:get-state",
  });
  const parsed = ExtensionStateSnapshotSchema.safeParse(response);
  return parsed.success ? parsed.data : null;
}

function DraftsSection({
  drafts,
  busyDraftId,
  onRetry,
  onDelete,
}: {
  readonly drafts: readonly FeedbackDraft[];
  readonly busyDraftId: string | null;
  readonly onRetry: (draftId: string) => void;
  readonly onDelete: (draftId: string) => void;
}): React.JSX.Element {
  return (
    <section className="section-card" aria-label="Saved drafts">
      <div className="section-head">
        <span>Pending drafts</span>
        <span>{drafts.length}</span>
      </div>
      <ul className="list">
        {drafts.map((draft) => (
          <li key={draft.id} className="list-item">
            <div className="item-main">
              <span className="item-title">
                {draft.title || "Untitled draft"}
              </span>
              <span className="item-meta">
                {draft.lastError ?? draft.trace.page.url}
              </span>
            </div>
            <div className="item-actions">
              <button
                type="button"
                className="btn-small"
                data-variant="primary"
                disabled={busyDraftId === draft.id}
                aria-label={`Retry ${draft.title}`}
                onClick={() => {
                  onRetry(draft.id);
                }}
              >
                <RefreshCw size={12} aria-hidden="true" />
                Retry
              </button>
              <button
                type="button"
                className="btn-small"
                aria-label={`Export ${draft.title}`}
                onClick={() => {
                  exportDraftLocally(draft);
                }}
              >
                <Download size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="btn-small"
                aria-label={`Delete ${draft.title}`}
                onClick={() => {
                  onDelete(draft.id);
                }}
              >
                <Trash2 size={12} aria-hidden="true" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecentIssuesSection({
  recent,
}: {
  readonly recent: readonly RecentSubmission[];
}): React.JSX.Element {
  return (
    <section className="section-card" aria-label="Recent issues">
      <div className="section-head">
        <span>Recent Tracker issues</span>
        <span>{recent.length}</span>
      </div>
      {recent.length === 0 ? (
        <div className="empty-note">
          Right-click any page → Feedback, or press Alt+Shift+F.
        </div>
      ) : (
        <ul className="list">
          {recent.slice(0, 6).map((item) => (
            <li key={item.identifier} className="list-item">
              <div className="item-main">
                <a
                  className="item-title"
                  href={item.issueUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {item.identifier} · {item.title}
                </a>
                <span className="item-meta">
                  {item.projectSlug ?? "No project"} · {item.pageUrl}
                </span>
              </div>
              <ExternalLink size={13} aria-hidden="true" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PopupApp({
  initialState = null,
  initialError = null,
}: {
  readonly initialState?: ExtensionStateSnapshot | null;
  readonly initialError?: string | null;
}): React.JSX.Element {
  const [state, setState] = useState<ExtensionStateSnapshot | null>(
    initialState,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);

  const refreshState = useCallback(async () => {
    try {
      const next = await fetchExtensionState();
      if (next !== null) setState(next);
    } catch (loadError: unknown) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Unable to communicate with background service.",
      );
    }
  }, []);

  const handleCapture = async (mode: CaptureMode) => {
    setError(null);
    try {
      const raw: unknown = await chrome.runtime.sendMessage({
        type: "bf:trigger-capture",
        mode,
      });
      const parsed = TriggerResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok) {
        globalThis.close();
      } else {
        setError(
          parsed.success
            ? (parsed.data.error ?? "Unable to capture this tab.")
            : "Unable to capture this tab.",
        );
      }
    } catch (captureError: unknown) {
      setError(
        captureError instanceof Error
          ? captureError.message
          : "Capture failed on this tab.",
      );
    }
  };

  const handleRetryDraft = async (draftId: string) => {
    setBusyDraftId(draftId);
    setError(null);
    try {
      const raw: unknown = await chrome.runtime.sendMessage({
        type: "bf:retry-draft",
        draftId,
      });
      const parsed = SubmitResultSchema.safeParse(raw);
      if (parsed.success && !parsed.data.ok) {
        setError(parsed.data.error);
      }
      await refreshState();
    } finally {
      setBusyDraftId(null);
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    await chrome.runtime.sendMessage({ type: "bf:delete-draft", draftId });
    await refreshState();
  };

  return (
    <main className="popup-shell">
      <header className="popup-header">
        <h1 className="popup-title">Browser Feedback</h1>
        <span
          className="status-pill"
          data-state={state?.trackerReachable === true ? "ok" : "offline"}
        >
          <span className="status-dot" aria-hidden="true" />
          {state === null
            ? "Checking…"
            : state.trackerReachable
              ? "Tracker connected"
              : "Offline (local export)"}
        </span>
      </header>

      <div className="actions-grid" role="group" aria-label="Capture feedback">
        <button
          type="button"
          className="action-card"
          onClick={() => {
            void handleCapture("text");
          }}
        >
          <MessageSquarePlus size={18} aria-hidden="true" />
          <span>Text comment</span>
        </button>
        <button
          type="button"
          className="action-card"
          onClick={() => {
            void handleCapture("screenshot-page");
          }}
        >
          <Camera size={18} aria-hidden="true" />
          <span>Screenshot page</span>
        </button>
        <button
          type="button"
          className="action-card"
          onClick={() => {
            void handleCapture("screenshot-area");
          }}
        >
          <Crop size={18} aria-hidden="true" />
          <span>Screenshot area</span>
        </button>
      </div>

      {error !== null && (
        <div className="banner-error" role="alert">
          {error}
        </div>
      )}

      {state !== null && state.drafts.length > 0 && (
        <DraftsSection
          drafts={state.drafts}
          busyDraftId={busyDraftId}
          onRetry={(id) => {
            void handleRetryDraft(id);
          }}
          onDelete={(id) => {
            void handleDeleteDraft(id);
          }}
        />
      )}

      <RecentIssuesSection recent={state?.recent ?? []} />

      <footer className="popup-footer">
        <span>Shortcut: Alt+Shift+F</span>
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            void chrome.runtime.openOptionsPage();
          }}
        >
          <Settings size={13} aria-hidden="true" />
          Settings
        </button>
      </footer>
    </main>
  );
}
