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

export function KeyboardHelpDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="hn-dialog-backdrop" />
        <Dialog.Popup className="hn-dialog-popup">
          <Dialog.Title style={{ margin: "0 0 10px", fontSize: "15px" }}>
            Keyboard Shortcuts
          </Dialog.Title>
          <dl className="hn-kv-grid" style={{ margin: 0 }}>
            {SHORTCUTS.map((item) => (
              <div key={item.key} style={{ display: "contents" }}>
                <dt
                  style={{ fontFamily: "var(--hn-font-mono)", fontWeight: 700 }}
                >
                  {item.key}
                </dt>
                <dd style={{ margin: 0 }}>{item.desc}</dd>
              </div>
            ))}
          </dl>
          <div style={{ marginTop: "14px", textAlign: "right" }}>
            <Dialog.Close className="hn-btn">Close</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
