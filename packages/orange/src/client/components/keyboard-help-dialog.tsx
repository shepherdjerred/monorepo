import { Fragment } from "react";
import { Dialog } from "@base-ui/react/dialog";

const SHORTCUTS: readonly { readonly key: string; readonly desc: string }[] = [
  { key: "j / k", desc: "Next / previous story or root comment" },
  { key: "o / Enter", desc: "Open focused story link" },
  { key: "c", desc: "Open comments for focused story" },
  { key: "v", desc: "Upvote focused story" },
  { key: "s", desc: "Bookmark / save focused story" },
  { key: "h", desc: "Hide focused story" },
  { key: "n", desc: "Jump to next new comment (in thread)" },
  { key: "x", desc: "Collapse / expand focused comment" },
  { key: "/", desc: "Go to search" },
  { key: "?", desc: "Toggle this shortcuts dialog" },
];

export default function KeyboardHelpDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="hn-dialog-backdrop" />
        <Dialog.Popup className="hn-dialog-popup">
          <Dialog.Title>Keyboard shortcuts</Dialog.Title>
          <dl className="hn-kv-grid">
            {SHORTCUTS.map((item) => (
              <Fragment key={item.key}>
                <dt>
                  <kbd>{item.key}</kbd>
                </dt>
                <dd>{item.desc}</dd>
              </Fragment>
            ))}
          </dl>
          <Dialog.Close className="hn-btn">Close</Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
