import { Code2, Maximize2, PanelRightOpen, RotateCcw, X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

const DIALOG_LIGHT_DISMISS_ATTRS: Readonly<Record<string, string>> = {
  closedby: "any",
};

export function WidgetToolbar(props: {
  readonly streaming: boolean;
  readonly hasTree: boolean;
  readonly showSource: boolean;
  readonly onReset: () => void;
  readonly onExpand: () => void;
  readonly onOpenWorkbench?: (() => void) | undefined;
  readonly onToggleSource: () => void;
}) {
  return (
    <div className="iris-ui-widget-toolbar">
      {props.streaming ? (
        <span className="iris-ui-streaming-pill">Updating…</span>
      ) : null}
      {props.hasTree ? (
        <>
          <button
            type="button"
            className="iris-ui-util-btn"
            data-iris-tooltip="Reset widget state"
            aria-label="Reset widget state"
            onClick={props.onReset}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="iris-ui-util-btn"
            data-iris-tooltip="Expand interactive view"
            aria-label="Expand interactive view"
            onClick={props.onExpand}
          >
            <Maximize2 size={13} aria-hidden="true" />
          </button>
          {props.onOpenWorkbench === undefined ? null : (
            <button
              type="button"
              className="iris-ui-util-btn"
              data-iris-tooltip="Open in side panel"
              aria-label="Open in side panel"
              onClick={props.onOpenWorkbench}
            >
              <PanelRightOpen size={13} aria-hidden="true" />
            </button>
          )}
        </>
      ) : null}
      <button
        type="button"
        className={
          props.showSource
            ? "iris-ui-util-btn iris-ui-util-active"
            : "iris-ui-util-btn"
        }
        data-iris-tooltip={props.showSource ? "Hide source" : "View UI source"}
        aria-label={props.showSource ? "Hide source" : "View UI source"}
        onClick={props.onToggleSource}
      >
        <Code2 size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

export function WidgetExpandDialog({
  open,
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="iris-ui-expand-dialog"
      aria-labelledby={titleId}
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (
          typeof HTMLDialogElement !== "undefined" &&
          "closedBy" in HTMLDialogElement.prototype
        ) {
          return;
        }
        const dialog = dialogRef.current;
        if (dialog === null || event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const isInside =
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        if (!isInside) onClose();
      }}
    >
      <div className="iris-ui-expand-header">
        <span id={titleId} className="iris-ui-expand-title">
          Interactive View
        </span>
        <button
          type="button"
          className="iris-ui-util-btn"
          aria-label="Close expanded view"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="iris-ui-expand-body">{children}</div>
    </dialog>
  );
}
