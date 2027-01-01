import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import {
  Archive,
  ArchiveRestore,
  Pencil,
  Pin,
  PinOff,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import {
  useIsMobileViewport,
  useModalDialogSync,
} from "#src/features/mobile/mobile-hooks.ts";
import { useLiveSheetDrag } from "#src/features/mobile/use-sheet-drag.ts";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import {
  closeAnimatedDialog,
  commandCloseAttrs,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";

export function SheetModalDialog({
  open,
  title,
  titleId,
  closeLabel,
  className = "iris-sheet-modal",
  bodyClassName = "iris-dialog-body",
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly titleId: string;
  readonly closeLabel: string;
  readonly className?: string;
  readonly bodyClassName?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const dialogId = useId();
  const isMobile = useIsMobileViewport();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useDialogLightDismiss(dialogRef, open);
  const dragProps = useLiveSheetDrag({
    sheetRef: dialogRef,
    onClose: () => {
      dialogRef.current?.close();
    },
    enabled: isMobile,
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) closeAnimatedDialog(dialog);
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      id={dialogId}
      className={className}
      aria-labelledby={titleId}
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="iris-dialog-inner">
        <div className="iris-sheet-grabber-bar" {...dragProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        <header className="iris-dialog-header" {...dragProps}>
          <h1 id={titleId} tabIndex={-1} className="iris-dialog-title">
            {title}
          </h1>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label={closeLabel}
            onClick={onClose}
            {...commandCloseAttrs(dialogId)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className={bodyClassName}>{children}</div>
      </div>
    </dialog>
  );
}

export function MobileSheetDialog({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useModalDialogSync(dialogRef, open);

  const closeDialog = () => {
    closeAnimatedDialog(dialogRef.current);
  };

  const dragProps = useLiveSheetDrag({
    sheetRef: dialogRef,
    scrollBodyRef: bodyRef,
    onClose: () => {
      dialogRef.current?.close();
    },
  });

  return (
    <dialog
      ref={dialogRef}
      className="iris-mobile-sheet"
      aria-labelledby={titleId}
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="iris-mobile-sheet-inner">
        <div className="iris-sheet-grabber-bar" {...dragProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        <header className="iris-sheet-header" {...dragProps}>
          <div className="iris-sheet-heading-group">
            <h1
              id={titleId}
              tabIndex={-1}
              autoFocus
              className="iris-sheet-title"
            >
              {title}
            </h1>
            {subtitle === undefined || subtitle === "" ? null : (
              <span className="iris-sheet-subtitle">{subtitle}</span>
            )}
          </div>
          <button
            type="button"
            className="iris-sheet-done-btn"
            onClick={closeDialog}
          >
            Done
          </button>
        </header>
        <div ref={bodyRef} className="iris-sheet-body">
          {children}
        </div>
      </div>
    </dialog>
  );
}

export function MobileChatActionsSheet({
  open,
  topic,
  onClose,
  chatActions,
}: {
  readonly open: boolean;
  readonly topic: SessionMeta | undefined;
  readonly onClose: () => void;
  readonly chatActions: ChatActionHandlers;
}) {
  const runAndClose = (fn: () => void) => {
    onClose();
    fn();
  };
  const archived = topic !== undefined && topic.archivedAt !== null;

  return (
    <MobileSheetDialog
      open={open && topic !== undefined}
      title={topic?.title ?? "Chat actions"}
      subtitle="Topic chat actions"
      onClose={onClose}
    >
      {topic === undefined ? null : (
        <div className="iris-menu-list iris-sheet-actions">
          <button
            type="button"
            className="iris-menu-item iris-sheet-action-item"
            onClick={() => {
              runAndClose(() => {
                chatActions.onRenameChat(topic);
              });
            }}
          >
            <Pencil size={16} aria-hidden="true" />
            <span>Rename chat</span>
          </button>
          <button
            type="button"
            className="iris-menu-item iris-sheet-action-item"
            onClick={() => {
              runAndClose(() => {
                chatActions.onEditTags(topic);
              });
            }}
          >
            <Tag size={16} aria-hidden="true" />
            <span>Tags…</span>
          </button>
          <button
            type="button"
            className="iris-menu-item iris-sheet-action-item"
            onClick={() => {
              runAndClose(() => {
                chatActions.onTogglePinChat(topic);
              });
            }}
          >
            {topic.pinned ? (
              <PinOff size={16} aria-hidden="true" />
            ) : (
              <Pin size={16} aria-hidden="true" />
            )}
            <span>{topic.pinned ? "Unpin chat" : "Pin chat"}</span>
          </button>
          <button
            type="button"
            className="iris-menu-item iris-sheet-action-item"
            onClick={() => {
              runAndClose(() => {
                chatActions.onToggleArchiveChat(topic);
              });
            }}
          >
            {archived ? (
              <ArchiveRestore size={16} aria-hidden="true" />
            ) : (
              <Archive size={16} aria-hidden="true" />
            )}
            <span>{archived ? "Restore chat" : "Archive chat"}</span>
          </button>
          <hr aria-hidden="true" className="iris-menu-sep" />
          <button
            type="button"
            className="iris-menu-item iris-sheet-action-item iris-menu-item-danger"
            onClick={() => {
              runAndClose(() => {
                chatActions.onDeleteChat(topic);
              });
            }}
          >
            <Trash2 size={16} aria-hidden="true" />
            <span>Delete chat</span>
          </button>
        </div>
      )}
    </MobileSheetDialog>
  );
}
