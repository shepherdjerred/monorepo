import { Button, Dialog, DialogClose, Kbd } from "@shepherdjerred/console-ui";
import { SHORTCUT_SHEET } from "./shortcuts.ts";

export function ShortcutSheet({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Keyboard shortcuts"
      size="sm"
      actions={<DialogClose render={<Button>Close</Button>} />}
    >
      <dl className="ar-shortcuts">
        {SHORTCUT_SHEET.map((row) => (
          <div key={row.keys}>
            <dt>
              <Kbd>{row.keys}</Kbd>
            </dt>
            <dd>{row.does}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
