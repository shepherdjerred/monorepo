import { WorkspaceDialog } from "#app/workspace-dialog.tsx";
import { Icon } from "./icons.tsx";

export const SHORTCUT_GROUPS: readonly {
  title: string;
  items: readonly { keys: readonly string[]; label: string }[];
}[] = [
  {
    title: "General",
    items: [
      { keys: ["Q"], label: "Quick Add task" },
      { keys: ["A"], label: "Add task inline" },
      { keys: ["/"], label: "Search workspace" },
      { keys: ["Cmd/Ctrl", "K"], label: "Command palette" },
      { keys: ["M"], label: "Toggle sidebar" },
      { keys: ["?"], label: "Keyboard shortcuts" },
      { keys: ["Cmd/Ctrl", "Z"], label: "Undo last action" },
      { keys: ["Esc"], label: "Close modal or clear selection" },
    ],
  },
  {
    title: "Navigation",
    items: [
      { keys: ["G", "I"], label: "Go to Inbox" },
      { keys: ["G", "T"], label: "Go to Today" },
      { keys: ["G", "U"], label: "Go to Upcoming" },
      { keys: ["G", "B"], label: "Go to Priority Board" },
      { keys: ["G", "C"], label: "Go to Completed" },
    ],
  },
  {
    title: "Tasks (focused or selected)",
    items: [
      { keys: ["↑", "↓"], label: "Move between tasks" },
      { keys: ["Enter"], label: "Open focused task" },
      { keys: ["E"], label: "Edit task" },
      { keys: ["T"], label: "Schedule task" },
      { keys: ["L"], label: "Edit labels" },
      { keys: ["V"], label: "Move to project" },
      { keys: ["1", "4"], label: "Set priority P1–P4" },
    ],
  },
];

export function ShortcutsModal(props: { open: boolean; onClose: () => void }) {
  if (!props.open) return null;
  return (
    <WorkspaceDialog
      title="Keyboard shortcuts"
      className="shortcuts-dialog"
      onDismiss={props.onClose}
    >
      <div className="shortcuts-modal">
        <header className="shortcuts-modal-header">
          <h2>Keyboard shortcuts</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            onClick={props.onClose}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="shortcuts-modal-grid">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="shortcuts-group">
              <h3>{group.title}</h3>
              <dl className="shortcut-list">
                {group.items.map((item) => (
                  <div key={item.label} className="shortcut-row">
                    <dd>{item.label}</dd>
                    <dt>
                      {item.keys.map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </dt>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </WorkspaceDialog>
  );
}
