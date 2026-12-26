import { useCallback, useId } from "react";

/**
 * Native modal confirmation dialog for destructive actions.
 * Focus defaults to the safe Cancel action per platform dialog guidelines.
 */
export function ConfirmDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly pending?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const titleId = useId();
  const { open, onConfirm, onCancel } = props;

  const attachDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog === null) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  if (!open) return null;

  return (
    <dialog
      ref={attachDialog}
      className="hn-confirm-dialog"
      aria-labelledby={titleId}
      onClose={(event) => {
        const dialog = event.currentTarget;
        const choice = dialog.returnValue;
        dialog.returnValue = "";
        if (choice === "confirm") {
          onConfirm();
        } else {
          onCancel();
        }
      }}
    >
      <h1 id={titleId} className="hn-confirm-title">
        {props.title}
      </h1>
      <p className="hn-confirm-body">{props.body}</p>
      <form method="dialog" className="hn-form-actions">
        <button
          type="submit"
          value="cancel"
          className="hn-btn"
          autoFocus
          disabled={props.pending}
        >
          Cancel
        </button>
        <button
          type="submit"
          value="confirm"
          className="hn-btn hn-btn-danger"
          disabled={props.pending}
        >
          {props.pending === true ? "Working…" : props.confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
