import { Button } from "@shepherdjerred/console-ui";
import { CheckCircle2Icon, SendIcon } from "lucide-react";
import { useId } from "react";
import type { StateObject } from "#shared/state.ts";
import { useModalDialog } from "#client/lib/modal-dialog.ts";
import type { useFocusedArtifactState } from "./focused-state.ts";

export type ArtifactStateInlineProps = {
  readonly revision: number;
  readonly submittedRev: number | null;
  readonly hasSavedData: boolean;
  readonly trustedAutoSubmit: boolean;
  readonly autoSubmitSecondsLeft: number | null;
  readonly saving: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onSubmit: () => void;
};

function statusLabel(options: {
  readonly saving: boolean;
  readonly submitting: boolean;
  readonly revision: number;
  readonly submittedRev: number | null;
  readonly autoSubmitSecondsLeft: number | null;
  readonly trustedAutoSubmit: boolean;
  readonly error: string | null;
}): string {
  const {
    saving,
    submitting,
    revision,
    submittedRev,
    autoSubmitSecondsLeft,
    trustedAutoSubmit,
    error,
  } = options;
  if (error !== null) return error;
  if (submitting) return "Sending to agent…";
  if (saving) return "Saving…";
  if (autoSubmitSecondsLeft !== null) {
    return `Sending in ${String(autoSubmitSecondsLeft)}s…`;
  }
  if (submittedRev === revision && revision > 0) {
    return `Sent · rev ${String(revision)}`;
  }
  if (revision === 0) {
    return trustedAutoSubmit ? "Auto-saves & sends" : "Autosaves draft";
  }
  return `Saved · rev ${String(revision)}`;
}

/**
 * Compact inline state status + send action rendered inside the single flush
 * Focused bottom bar (no stacked floating card, no Reset/View JSON clutter).
 */
export function ArtifactStateInline({
  revision,
  submittedRev,
  hasSavedData,
  trustedAutoSubmit,
  autoSubmitSecondsLeft,
  saving,
  submitting,
  error,
  onSubmit,
}: ArtifactStateInlineProps): React.JSX.Element {
  const isSubmittedCurrent = revision > 0 && submittedRev === revision;
  const label = statusLabel({
    saving,
    submitting,
    revision,
    submittedRev,
    autoSubmitSecondsLeft,
    trustedAutoSubmit,
    error,
  });

  const showSendNow = !isSubmittedCurrent && hasSavedData;

  return (
    <div
      className="ar-state-inline"
      data-testid="artifact-state-bar"
      data-error={error !== null}
      data-submitted={isSubmittedCurrent}
    >
      <span className="ar-form-status" role="status" aria-live="polite">
        {isSubmittedCurrent ? (
          <CheckCircle2Icon aria-hidden="true" size={14} />
        ) : autoSubmitSecondsLeft === null ? null : (
          <span className="ar-dot ar-state-dot" aria-hidden="true" />
        )}
        <span>{label}</span>
      </span>
      {showSendNow ? (
        <Button
          variant={trustedAutoSubmit ? "default" : "primary"}
          disabled={saving || submitting}
          onClick={onSubmit}
        >
          <SendIcon aria-hidden="true" size={13} />
          <span>{trustedAutoSubmit ? "Send now" : "Send to agent"}</span>
        </Button>
      ) : null}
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
              Send responses to agent?
            </h2>
            <p className="ar-form-modal-copy">
              This posts your selected answers as a review comment and wakes any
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
              <span>{submitting ? "Sending…" : "Send responses"}</span>
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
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
