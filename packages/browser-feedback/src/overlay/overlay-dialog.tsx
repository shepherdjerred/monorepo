import { useId } from "react";
import { X } from "lucide-react";
import type {
  AnnotationAction,
  AnnotationHistoryState,
} from "#domain/annotations.ts";
import type { RecentSubmission } from "#domain/schemas.ts";
import type { OverlayOpenPayload } from "#shared/messages.ts";
import { AnnotationCanvas } from "./annotation-canvas.tsx";
import { ComposerRail } from "./composer-rail.tsx";
import type { ComposerValues } from "./composer-sections.tsx";
import { resolveDialogTitle } from "./overlay-helpers.ts";
import { SubmissionSuccessCard } from "./submission-success-card.tsx";

type OverlayDialogProps = {
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly onDialogCancel: (
    event: React.SyntheticEvent<HTMLDialogElement>,
  ) => void;
  readonly onDialogClose: (
    event: React.SyntheticEvent<HTMLDialogElement>,
  ) => void;
  readonly onDialogKeyDown: (
    event: React.KeyboardEvent<HTMLDialogElement>,
  ) => void;
  readonly payload: OverlayOpenPayload;
  readonly screenshotDataUrl: string | undefined;
  readonly annotationState: AnnotationHistoryState;
  readonly dispatch: React.Dispatch<AnnotationAction>;
  readonly focusedPinId: string | null;
  readonly onPinAdded: (pinId: string) => void;
  readonly values: ComposerValues;
  readonly onValuesChange: (next: ComposerValues) => void;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly exportNotice: string | null;
  readonly submission: RecentSubmission | null;
  readonly submitWarning: string | null;
  readonly confirmDiscard: boolean;
  readonly onRequestClose: () => void;
  readonly onDiscard: () => void;
  readonly onKeepEditing: () => void;
  readonly onSubmit: () => void;
  readonly onSaveDraft: () => void;
  readonly onExportLocal: () => void;
  readonly onAttachVisibleScreenshot: () => void;
};

export function OverlayDialog({
  dialogRef,
  onDialogCancel,
  onDialogClose,
  onDialogKeyDown,
  payload,
  screenshotDataUrl,
  annotationState,
  dispatch,
  focusedPinId,
  onPinAdded,
  values,
  onValuesChange,
  submitting,
  error,
  exportNotice,
  submission,
  submitWarning,
  confirmDiscard,
  onRequestClose,
  onDiscard,
  onKeepEditing,
  onSubmit,
  onSaveDraft,
  onExportLocal,
  onAttachVisibleScreenshot,
}: OverlayDialogProps): React.JSX.Element {
  const headingId = useId();
  const guardMsgId = useId();
  const hasScreenshot = screenshotDataUrl !== undefined;

  const composerElement = (
    <ComposerRail
      values={values}
      onChange={onValuesChange}
      hasScreenshot={hasScreenshot}
      annotations={annotationState.items}
      focusedPinId={focusedPinId}
      onUpdatePinNote={(id, note) => {
        dispatch({ type: "updatePinNote", id, note });
      }}
      onDeletePin={(id) => {
        dispatch({ type: "delete", id });
      }}
      trace={payload.trace}
      projects={payload.bootstrap?.projects ?? []}
      trackerReachable={payload.trackerReachable}
      submitting={submitting}
      error={error}
      exportNotice={exportNotice}
      onSubmit={onSubmit}
      onSaveDraft={onSaveDraft}
      onExportLocal={onExportLocal}
      {...(hasScreenshot
        ? {}
        : { onRequestScreenshot: onAttachVisibleScreenshot })}
    />
  );

  return (
    <dialog
      ref={(node) => {
        dialogRef.current = node;
        if (node !== null && !node.open) {
          node.showModal();
        }
      }}
      className="bf-dialog"
      data-size={hasScreenshot && submission === null ? "editor" : "compact"}
      aria-labelledby={headingId}
      onCancel={onDialogCancel}
      onClose={onDialogClose}
      onKeyDown={onDialogKeyDown}
    >
      <header className="bf-header">
        <div className="bf-header-left">
          <h1 id={headingId} className="bf-dialog-title">
            {resolveDialogTitle(submission, hasScreenshot)}
          </h1>
          <span
            className="bf-pill"
            data-tone={payload.trackerReachable ? "ok" : "warn"}
          >
            {payload.trackerReachable ? "Tracker AI · Triage" : "Offline mode"}
          </span>
        </div>
        <button
          type="button"
          className="bf-tool-btn"
          aria-label="Close feedback overlay"
          onClick={onRequestClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      {confirmDiscard && (
        <div className="bf-close-guard" role="alert">
          <span id={guardMsgId}>Discard unsaved feedback and annotations?</span>
          <div className="bf-btn-row">
            <button
              type="button"
              className="bf-btn"
              data-variant="danger"
              aria-describedby={guardMsgId}
              onClick={onDiscard}
            >
              Discard
            </button>
            <button
              ref={(btn) => {
                btn?.focus();
              }}
              type="button"
              className="bf-btn"
              onClick={onKeepEditing}
            >
              Keep editing
            </button>
          </div>
        </div>
      )}

      {submission === null ? (
        hasScreenshot ? (
          <div className="bf-editor-body">
            <AnnotationCanvas
              screenshotDataUrl={screenshotDataUrl}
              state={annotationState}
              dispatch={dispatch}
              onPinAdded={onPinAdded}
            />
            {composerElement}
          </div>
        ) : (
          composerElement
        )
      ) : (
        <SubmissionSuccessCard
          submission={submission}
          warning={submitWarning}
          onDone={onDiscard}
        />
      )}
    </dialog>
  );
}
