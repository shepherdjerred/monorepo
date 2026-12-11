import { Button, Dialog, DialogClose } from "@shepherdjerred/console-ui";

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
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      finalFocus={() =>
        frameId === null
          ? true
          : (document.querySelector<HTMLElement>(
              `[data-frame-chip="${CSS.escape(frameId)}"] .ar-cv-chip-main`,
            ) ?? false)
      }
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
            onClick={onConfirm}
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
