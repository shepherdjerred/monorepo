import { Button } from "@shepherdjerred/console-ui";
import {
  CheckCircle2Icon,
  Code2Icon,
  RotateCcwIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";
import type { StateObject } from "#shared/state.ts";
import { useModalDialog } from "#client/lib/modal-dialog.ts";
import type { useFocusedArtifactState } from "./focused-state.ts";

export type ArtifactStateBarProps = {
  readonly data: StateObject;
  readonly revision: number;
  readonly submittedRev: number | null;
  readonly hasSavedData: boolean;
  readonly saving: boolean;
  readonly submitting: boolean;
  readonly resetting: boolean;
  readonly error: string | null;
  readonly onSubmit: () => void;
  readonly onReset: () => void;
};

function statusLabel(options: {
  readonly saving: boolean;
  readonly submitting: boolean;
  readonly revision: number;
  readonly submittedRev: number | null;
  readonly error: string | null;
}): string {
  const { saving, submitting, revision, submittedRev, error } = options;
  if (error !== null) return error;
  if (submitting) return "Submitting responses…";
  if (saving) return "Saving draft…";
  if (revision === 0) return "Autosaves draft";
  if (submittedRev === revision) return `Submitted · rev ${String(revision)}`;
  if (submittedRev !== null) {
    return `Draft updated · rev ${String(revision)} (submitted rev ${String(submittedRev)})`;
  }
  return `Draft saved · rev ${String(revision)}`;
}

/**
 * Trusted host chrome bar for interactive artifacts (HTML forms and Markdown
 * decision blocks). Gives the reviewer explicit visibility over persisted JSON,
 * draft/submitted revision status, reset, and submission to waiting agents.
 */
export function ArtifactStateBar({
  data,
  revision,
  submittedRev,
  hasSavedData,
  saving,
  submitting,
  resetting,
  error,
  onSubmit,
  onReset,
}: ArtifactStateBarProps): React.JSX.Element {
  const [showJson, setShowJson] = useState(false);
  const isSubmittedCurrent = revision > 0 && submittedRev === revision;
  const label = statusLabel({
    saving,
    submitting,
    revision,
    submittedRev,
    error,
  });

  return (
    <div className="ar-form-bar-wrap" data-testid="artifact-state-bar">
      {showJson ? (
        <div
          className="ar-form-json"
          data-testid="artifact-state-json"
          role="region"
          aria-label="Saved state JSON"
        >
          <div className="ar-form-json-head">
            <span>Persisted state (rev {String(revision)})</span>
            <button
              type="button"
              className="ar-md-tool-btn"
              aria-label="Close JSON preview"
              onClick={() => {
                setShowJson(false);
              }}
            >
              <XIcon aria-hidden="true" size={13} />
            </button>
          </div>
          <pre>
            <code>{JSON.stringify(data, null, 2)}</code>
          </pre>
        </div>
      ) : null}
      <div
        className="ar-form-bar"
        data-error={error !== null}
        data-submitted={isSubmittedCurrent}
      >
        <span className="ar-form-status" role="status" aria-live="polite">
          {isSubmittedCurrent ? (
            <CheckCircle2Icon aria-hidden="true" size={14} />
          ) : null}
          <span>{label}</span>
        </span>
        <div className="ar-form-actions">
          <button
            type="button"
            className="ar-md-tool-btn"
            aria-expanded={showJson}
            onClick={() => {
              setShowJson((open) => !open);
            }}
          >
            <Code2Icon aria-hidden="true" size={13} />
            <span>View JSON</span>
          </button>
          <button
            type="button"
            className="ar-md-tool-btn"
            disabled={!hasSavedData || resetting || submitting}
            onClick={onReset}
          >
            <RotateCcwIcon aria-hidden="true" size={13} />
            <span>Reset</span>
          </button>
          <Button
            variant="primary"
            disabled={!hasSavedData || saving || submitting || resetting}
            onClick={onSubmit}
          >
            <SendIcon aria-hidden="true" size={13} />
            <span>
              {isSubmittedCurrent ? "Resubmit responses" : "Submit responses"}
            </span>
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Trusted host confirmation `<dialog>` shown whenever an opaque-origin iframe
 * requests submission (`stateSubmit`), ensuring untrusted artifact code can
 * never post a human review comment without explicit host confirmation.
 */
export function SubmitConfirmModal({
  open,
  summary,
  data,
  submitting,
  onConfirm,
  onClose,
}: {
  readonly open: boolean;
  readonly summary?: string | undefined;
  readonly data: StateObject;
  readonly submitting: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const titleId = useId();
  const { dialogRef, onPointerDown, onPointerUp } = useModalDialog(open);

  return (
    <dialog
      ref={dialogRef}
      className="ar-form-modal"
      data-testid="submit-confirm-modal"
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
    >
      {open ? (
        <div className="ar-form-modal-body">
          <header className="ar-form-modal-head">
            <h2 id={titleId} className="ar-form-modal-title">
              Submit responses to agent?
            </h2>
            <p className="ar-form-modal-copy">
              This posts your saved answers as a review comment and wakes any
              waiting agent.
            </p>
            {summary === undefined || summary === "" ? null : (
              <p className="ar-form-modal-summary">{summary}</p>
            )}
          </header>
          <pre className="ar-form-modal-json">
            <code>{JSON.stringify(data, null, 2)}</code>
          </pre>
          <div className="ar-form-modal-foot">
            <Button type="button" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={submitting}
              onClick={onConfirm}
            >
              <SendIcon aria-hidden="true" size={13} />
              <span>{submitting ? "Submitting…" : "Submit responses"}</span>
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

export function FocusedStateFooter({
  state,
  diffMode,
}: {
  readonly state: ReturnType<typeof useFocusedArtifactState>;
  readonly diffMode: boolean;
}): React.JSX.Element | null {
  if (diffMode || !state.showBar) return null;
  return (
    <ArtifactStateBar
      data={state.data}
      revision={state.revision}
      submittedRev={state.submittedRev}
      hasSavedData={state.hasSavedData}
      saving={state.saving}
      submitting={state.submitting}
      resetting={state.resetting}
      error={state.error}
      onSubmit={state.directSubmit}
      onReset={state.reset}
    />
  );
}

export function FocusedStateModal({
  state,
}: {
  readonly state: ReturnType<typeof useFocusedArtifactState>;
}): React.JSX.Element {
  return (
    <SubmitConfirmModal
      open={state.submitPrompt !== null}
      summary={state.submitPrompt?.summary}
      data={state.data}
      submitting={state.submitting}
      onConfirm={state.confirmSubmit}
      onClose={state.closeSubmitPrompt}
    />
  );
}
