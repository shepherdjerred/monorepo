import { Button, Dialog, DialogClose } from "@shepherdjerred/console-ui";
import { useEffect, useRef } from "react";

function focusHostDocument(): void {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    active.isConnected &&
    active.tagName !== "IFRAME"
  ) {
    return;
  }
  const target =
    document.querySelector<HTMLElement>(
      '[data-testid="canvas-viewport"][tabindex]',
    ) ?? document.querySelector<HTMLElement>("#content");
  target?.focus({ preventScroll: true });
}

/** Confirms removing frames from the board; the artifacts themselves are never deleted. */
export function RemoveDialog({
  titles,
  frameId,
  open,
  onClose,
  onConfirm,
}: {
  readonly titles: readonly string[];
  /**
   * The one frame being removed, if it is one: closing without removing it
   * returns focus to its chip. Without it focus goes back to wherever it was
   * when the dialog opened, which is not the frame the reviewer acted on when
   * a click does not focus buttons (Safari).
   */
  readonly frameId: string | null;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): React.JSX.Element {
  const confirmedRef = useRef(false);
  const wasOpenRef = useRef(false);
  const lastFrameIdRef = useRef<string | null>(frameId);
  if (open) lastFrameIdRef.current = frameId;

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      confirmedRef.current = false;
      return;
    }
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    if (!confirmedRef.current) return;
    confirmedRef.current = false;
    // Restore focus to the host document once Base UI clears the modal's inert
    // lock so WebKit never leaves focus stranded on an unmounted button or
    // inside a background iframe/input and immediately delivers Mod+Z.
    queueMicrotask(focusHostDocument);
    const frame = requestAnimationFrame(focusHostDocument);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      finalFocus={() => {
        if (confirmedRef.current) return false;
        const targetId = lastFrameIdRef.current;
        return targetId === null
          ? true
          : (document.querySelector<HTMLElement>(
              `[data-frame-chip="${CSS.escape(targetId)}"] .ar-cv-chip-main`,
            ) ?? false);
      }}
      title={
        titles.length === 1
          ? `Remove “${titles[0] ?? ""}” from the board?`
          : `Remove ${String(titles.length)} frames from the board?`
      }
      actions={
        <>
          <DialogClose render={<Button>Cancel</Button>} />
          <Button
            variant="primary"
            data-testid="confirm-remove"
            onClick={() => {
              confirmedRef.current = true;
              onConfirm();
            }}
          >
            Remove from board
          </Button>
        </>
      }
    >
      <p>
        It leaves this board only. The artifact, its versions and its threads
        are kept, and Ctrl or ⌘ Z brings it back.
      </p>
    </Dialog>
  );
}
