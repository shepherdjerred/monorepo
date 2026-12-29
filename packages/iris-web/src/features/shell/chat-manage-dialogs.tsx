import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";

const DIALOG_LOCKED_ATTRS: Readonly<Record<string, string>> = {
  closedby: "none",
};

function PendingModalDialog({
  dialogRef,
  open,
  pending,
  titleId,
  describedById,
  title,
  closeLabel,
  onClose,
  children,
}: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly open: boolean;
  readonly pending: boolean;
  readonly titleId: string;
  readonly describedById?: string;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useDialogLightDismiss(dialogRef, open && !pending);
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={describedById}
      {...(pending ? DIALOG_LOCKED_ATTRS : DIALOG_LIGHT_DISMISS_ATTRS)}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        if (!pending) onClose();
      }}
    >
      <div className="iris-dialog-inner">
        <header className="iris-dialog-header">
          <h1 id={titleId} className="iris-dialog-title">
            {title}
          </h1>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label={closeLabel}
            disabled={pending}
            onClick={() => {
              if (!pending) onClose();
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function RenameChatDialog({
  session,
  pending,
  onConfirm,
  onClose,
}: {
  readonly session: SessionMeta | null;
  readonly pending: boolean;
  readonly onConfirm: (sessionId: string, title: string) => void;
  readonly onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (session !== null && !dialog.open) {
      setTitle(session.title);
      dialog.showModal();
      inputRef.current?.select();
    } else if (session === null && dialog.open) {
      closeAnimatedDialog(dialog);
    }
  }, [session]);

  return (
    <PendingModalDialog
      dialogRef={dialogRef}
      open={session !== null}
      pending={pending}
      titleId="iris-rename-title"
      title="Rename Chat"
      closeLabel="Close rename dialog"
      onClose={onClose}
    >
      <form
        className="iris-dialog-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const trimmed = title.trim();
          if (session !== null && trimmed !== "") {
            onConfirm(session.id, trimmed);
          }
        }}
      >
        <label className="iris-ui-field">
          <span className="iris-ui-label">Chat title</span>
          <input
            ref={inputRef}
            type="text"
            className="iris-ui-input"
            maxLength={120}
            required
            disabled={pending}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        </label>
        <div className="iris-dialog-footer">
          <button
            type="button"
            className="iris-btn"
            disabled={pending}
            onClick={() => {
              if (!pending) onClose();
            }}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="iris-btn iris-btn-primary"
            disabled={pending || title.trim() === ""}
          >
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </PendingModalDialog>
  );
}

export function DeleteChatDialog({
  session,
  pending,
  onConfirm,
  onClose,
}: {
  readonly session: SessionMeta | null;
  readonly pending: boolean;
  readonly onConfirm: (sessionId: string) => void;
  readonly onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (session !== null && !dialog.open) {
      dialog.showModal();
      cancelBtnRef.current?.focus();
    } else if (session === null && dialog.open) {
      closeAnimatedDialog(dialog);
    }
  }, [session]);

  return (
    <PendingModalDialog
      dialogRef={dialogRef}
      open={session !== null}
      pending={pending}
      titleId="iris-delete-title"
      describedById="iris-delete-desc"
      title="Delete chat?"
      closeLabel="Close delete confirmation"
      onClose={onClose}
    >
      <form
        className="iris-dialog-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || session === null) return;
          onConfirm(session.id);
        }}
      >
        <p id="iris-delete-desc" style={{ margin: 0 }}>
          Permanently delete <strong>{session?.title ?? "this chat"}</strong>{" "}
          and all of its messages and attachments from <code>jobs</code>? This
          cannot be undone.
        </p>
        <div className="iris-dialog-footer">
          <button
            ref={cancelBtnRef}
            type="button"
            className="iris-btn"
            disabled={pending}
            onClick={() => {
              if (!pending) onClose();
            }}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="iris-btn iris-btn-danger"
            disabled={pending}
          >
            {pending ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </form>
    </PendingModalDialog>
  );
}
