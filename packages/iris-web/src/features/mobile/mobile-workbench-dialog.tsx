import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import {
  useLiveSheetDrag,
  type LiveSheetDragHandlers,
} from "#src/features/mobile/use-sheet-drag.ts";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";

export type MobileWorkbenchRenderProps = {
  readonly dialogId: string;
  readonly titleId: string;
  readonly headerDragProps: LiveSheetDragHandlers;
  readonly onClose: () => void;
};

function MobileWorkbenchBody(
  props: MobileWorkbenchRenderProps & {
    readonly renderContent: (ctx: MobileWorkbenchRenderProps) => ReactNode;
  },
) {
  const { renderContent, dialogId, titleId, headerDragProps, onClose } = props;
  return renderContent({ dialogId, titleId, headerDragProps, onClose });
}

export function MobileWorkbenchDialog(props: {
  readonly onClose: () => void;
  readonly renderContent: (ctx: MobileWorkbenchRenderProps) => ReactNode;
}) {
  const dialogId = useId();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dragProps = useLiveSheetDrag({
    sheetRef: dialogRef,
    onClose: () => {
      dialogRef.current?.close();
    },
  });
  const handleAnimatedClose = useCallback(() => {
    closeAnimatedDialog(dialogRef.current);
  }, []);
  useDialogLightDismiss(dialogRef, true);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      id={dialogId}
      aria-labelledby={titleId}
      className="iris-workbench-mobile-dialog"
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        props.onClose();
      }}
    >
      <div className="iris-workbench-mobile-inner">
        <div className="iris-sheet-grabber-bar" {...dragProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        <MobileWorkbenchBody
          renderContent={props.renderContent}
          dialogId={dialogId}
          titleId={titleId}
          headerDragProps={dragProps}
          onClose={handleAnimatedClose}
        />
      </div>
    </dialog>
  );
}
