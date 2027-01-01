import { useCallback, useReducer, useRef, useState } from "react";
import { cropScreenshotDataUrl } from "#capture/canvas-renderer.ts";
import {
  annotationReducer,
  createInitialAnnotationState,
} from "#domain/annotations.ts";
import type { FeedbackDraft, RecentSubmission, Rect } from "#domain/schemas.ts";
import type {
  OverlayOpenPayload,
  SubmitFeedbackRequest,
  SubmitResult,
} from "#shared/messages.ts";
import { AreaSelector } from "./area-selector.tsx";
import type { ComposerValues } from "./composer-sections.tsx";
import { OverlayDialog } from "./overlay-dialog.tsx";
import {
  buildDraftFromOverlay,
  buildSubmitRequest,
  exportOverlayBundle,
} from "./overlay-helpers.ts";

export type FeedbackOverlayProps = {
  readonly payload: OverlayOpenPayload;
  readonly onProbeElement: (clientX: number, clientY: number) => Rect | null;
  readonly onClose: () => void;
  readonly onSubmitRequest: (
    request: SubmitFeedbackRequest,
  ) => Promise<SubmitResult>;
  readonly onSaveDraftRequest: (draft: FeedbackDraft) => Promise<void>;
  readonly onCaptureVisibleRequest: () => Promise<string | null>;
};

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function handleDialogClose(
  event: React.SyntheticEvent<HTMLDialogElement>,
): void {
  event.currentTarget.returnValue = "";
}

function formatSubmitFailure(
  result: Extract<SubmitResult, { ok: false }>,
): string {
  return result.savedDraftId === undefined
    ? result.error
    : `${result.error} Saved as local draft for retry.`;
}

function shouldDispatchUndoRedo(
  event: React.KeyboardEvent<HTMLDialogElement>,
): "undo" | "redo" | null {
  const target = event.nativeEvent.composedPath()[0];
  if (target instanceof HTMLElement && EDITABLE_TAGS.has(target.tagName)) {
    return null;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    return event.shiftKey ? "redo" : "undo";
  }
  return null;
}

async function captureBehindDialog(
  dialog: HTMLDialogElement | null,
  capture: () => Promise<string | null>,
): Promise<string | null> {
  dialog?.close();
  await new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(resolve);
    });
  });
  const captured = await capture();
  dialog?.showModal();
  return captured;
}

function initialComposerValues(payload: OverlayOpenPayload): ComposerValues {
  return {
    title: "",
    comment: "",
    kind: "bug",
    urgency: null,
    projectSlug: payload.suggestedProjectSlug,
    includeScreenshot: payload.screenshotDataUrl !== undefined,
    includeConsole: true,
    includeNetwork: true,
    includePageContext: true,
  };
}

export function FeedbackOverlay({
  payload,
  onProbeElement,
  onClose,
  onSubmitRequest,
  onSaveDraftRequest,
  onCaptureVisibleRequest,
}: FeedbackOverlayProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [selectingArea, setSelectingArea] = useState(
    payload.mode === "screenshot-area" &&
      payload.screenshotDataUrl !== undefined,
  );
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<
    string | undefined
  >(payload.screenshotDataUrl);
  const [annotationState, dispatch] = useReducer(
    annotationReducer,
    undefined,
    () => createInitialAnnotationState(),
  );
  const [focusedPinId, setFocusedPinId] = useState<string | null>(null);
  const [values, setValues] = useState<ComposerValues>(() =>
    initialComposerValues(payload),
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [submission, setSubmission] = useState<RecentSubmission | null>(null);
  const [submitWarning, setSubmitWarning] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const isDirty =
    submission === null &&
    (values.title.trim().length > 0 ||
      values.comment.trim().length > 0 ||
      annotationState.items.length > 0);

  const closeCleanly = useCallback(() => {
    dialogRef.current?.close();
    onClose();
  }, [onClose]);

  const handleDialogCancel = (
    event: React.SyntheticEvent<HTMLDialogElement>,
  ) => {
    if (!isDirty) {
      onClose();
      return;
    }
    event.preventDefault();
    setConfirmDiscard(true);
  };

  const handleAreaSelected = async (rect: Rect) => {
    if (payload.screenshotDataUrl === undefined) {
      setSelectingArea(false);
      return;
    }
    try {
      const cropped = await cropScreenshotDataUrl(
        payload.screenshotDataUrl,
        rect,
        { width: globalThis.innerWidth, height: globalThis.innerHeight },
      );
      setScreenshotDataUrl(cropped);
      setValues((prev) => ({ ...prev, includeScreenshot: true }));
    } catch (cropError: unknown) {
      setError(errorText(cropError, "Could not crop screenshot."));
    } finally {
      setSelectingArea(false);
    }
  };

  const handleSubmit = async () => {
    if (submitting || values.title.trim().length === 0) return;
    setSubmitting(true);
    setError(null);
    setExportNotice(null);
    try {
      const request = await buildSubmitRequest(
        payload,
        values,
        screenshotDataUrl,
        annotationState.items,
      );
      const result = await onSubmitRequest(request);
      if (result.ok) {
        setSubmission(result.submission);
        setSubmitWarning(result.warning ?? null);
      } else {
        setError(formatSubmitFailure(result));
      }
    } catch (submitError: unknown) {
      setError(errorText(submitError, "Submission failed."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveDraft = async () => {
    setError(null);
    try {
      const draft = await buildDraftFromOverlay(
        payload,
        values,
        screenshotDataUrl,
        annotationState.items,
      );
      await onSaveDraftRequest(draft);
      setExportNotice("Saved draft locally. Open the toolbar popup to retry.");
    } catch (draftError: unknown) {
      setError(errorText(draftError, "Could not save draft."));
    }
  };

  const handleExportLocal = async () => {
    setError(null);
    try {
      const notice = await exportOverlayBundle(
        payload,
        values,
        screenshotDataUrl,
        annotationState.items,
      );
      setExportNotice(notice);
    } catch (exportError: unknown) {
      setError(errorText(exportError, "Local export failed."));
    }
  };

  const handleAttachVisibleScreenshot = async () => {
    setError(null);
    const captured = await captureBehindDialog(
      dialogRef.current,
      onCaptureVisibleRequest,
    );
    if (captured === null) {
      setError("Unable to capture visible screenshot on this tab.");
    } else {
      setScreenshotDataUrl(captured);
      setValues((prev) => ({ ...prev, includeScreenshot: true }));
    }
  };

  if (selectingArea) {
    return (
      <AreaSelector
        onProbeElement={onProbeElement}
        onSelect={(rect) => {
          void handleAreaSelected(rect);
        }}
        onCancel={onClose}
      />
    );
  }

  return (
    <OverlayDialog
      dialogRef={dialogRef}
      onDialogCancel={handleDialogCancel}
      onDialogClose={handleDialogClose}
      onDialogKeyDown={(event) => {
        const action = shouldDispatchUndoRedo(event);
        if (action !== null) {
          event.preventDefault();
          dispatch({ type: action });
        }
      }}
      payload={payload}
      screenshotDataUrl={screenshotDataUrl}
      annotationState={annotationState}
      dispatch={dispatch}
      focusedPinId={focusedPinId}
      onPinAdded={setFocusedPinId}
      values={values}
      onValuesChange={setValues}
      submitting={submitting}
      error={error}
      exportNotice={exportNotice}
      submission={submission}
      submitWarning={submitWarning}
      confirmDiscard={confirmDiscard}
      onRequestClose={() => {
        if (isDirty && !confirmDiscard) {
          setConfirmDiscard(true);
        } else {
          closeCleanly();
        }
      }}
      onDiscard={closeCleanly}
      onKeepEditing={() => {
        setConfirmDiscard(false);
      }}
      onSubmit={() => {
        void handleSubmit();
      }}
      onSaveDraft={() => {
        void handleSaveDraft();
      }}
      onExportLocal={() => {
        void handleExportLocal();
      }}
      onAttachVisibleScreenshot={() => {
        void handleAttachVisibleScreenshot();
      }}
    />
  );
}
