import { useId } from "react";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";

const CHORD_WINDOW_MS = 750;
const BLOCKING_OVERLAY_SEL =
  "dialog[open], :popover-open:not(.iris-toast-stack)";
const G_CHORD_ROUTES: Readonly<Record<string, ChordRouteTarget>> = {
  h: "home",
  l: "library",
  b: "brain",
};

export type ChordRouteTarget = "home" | "library" | "brain";

export type GlobalShortcutHandlers = {
  readonly onTogglePalette: () => void;
  readonly onOpenPalette: () => void;
  readonly onNewChat: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onNavigateSession: (sessionId: ChordRouteTarget) => void;
  readonly onStopActiveStream: () => void;
  readonly onToggleSidebarCollapsed: () => void;
};

function isEditableNode(node: EventTarget | null): boolean {
  if (!(node instanceof HTMLElement)) return false;
  const { tagName } = node;
  return (
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    tagName === "SELECT" ||
    node.isContentEditable
  );
}

function isEditableFocusOutsideEmptyComposer(): boolean {
  const composer = document.querySelector<HTMLTextAreaElement>(
    "#iris-composer-input",
  );
  if (composer !== null && composer.value.trim() !== "") return true;
  const active = document.activeElement;
  return active !== null && active !== composer && isEditableNode(active);
}

function resolveModifierAction(
  event: KeyboardEvent,
  handlers: GlobalShortcutHandlers,
): (() => void) | null {
  if ((!event.metaKey && !event.ctrlKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    if (key === "f") return handlers.onOpenPalette;
    if (key === "o") return handlers.onNewChat;
    return null;
  }
  if (key === "k") return handlers.onTogglePalette;
  if (event.key === "\\") return handlers.onToggleSidebarCollapsed;
  if (event.key === ",") return handlers.onOpenSettings;
  return null;
}

function isPlainShortcutBlocked(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableNode(event.target) ||
    isEditableNode(document.activeElement) ||
    document.querySelector(BLOCKING_OVERLAY_SEL) !== null
  );
}

export function attachGlobalShortcuts(
  getHandlers: () => GlobalShortcutHandlers,
): () => void {
  let pendingGUntil = 0;
  let chordTimer: ReturnType<typeof setTimeout> | null = null;
  const clearChord = () => {
    pendingGUntil = 0;
    if (chordTimer !== null) clearTimeout(chordTimer);
    chordTimer = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const handlers = getHandlers();
    const modAction = resolveModifierAction(event, handlers);
    if (modAction !== null) {
      clearChord();
      event.preventDefault();
      modAction();
      return;
    }
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      document.querySelector(BLOCKING_OVERLAY_SEL) === null &&
      !isEditableFocusOutsideEmptyComposer()
    ) {
      clearChord();
      handlers.onStopActiveStream();
      return;
    }
    if (isPlainShortcutBlocked(event)) {
      clearChord();
      return;
    }
    if (event.key === "?") {
      clearChord();
      event.preventDefault();
      handlers.onOpenShortcuts();
      return;
    }
    if (event.shiftKey) {
      clearChord();
      return;
    }
    const key = event.key.toLowerCase();
    if (pendingGUntil > Date.now()) {
      clearChord();
      const route = G_CHORD_ROUTES[key];
      if (route !== undefined) {
        event.preventDefault();
        handlers.onNavigateSession(route);
      }
    } else if (key === "g" && !event.repeat) {
      clearChord();
      pendingGUntil = Date.now() + CHORD_WINDOW_MS;
      chordTimer = setTimeout(clearChord, CHORD_WINDOW_MS);
    }
  };
  globalThis.addEventListener("keydown", onKeyDown);
  globalThis.addEventListener("blur", clearChord);
  return () => {
    clearChord();
    globalThis.removeEventListener("keydown", onKeyDown);
    globalThis.removeEventListener("blur", clearChord);
  };
}

type ShortcutEntry = {
  readonly id: string;
  readonly label: string;
  readonly keys: readonly string[];
  readonly chord?: boolean;
};

type ShortcutGroup = {
  readonly id: string;
  readonly title: string;
  readonly items: readonly ShortcutEntry[];
};

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: "navigation",
    title: "Navigation",
    items: [
      { id: "quick-switcher", label: "Quick switcher", keys: ["⌘K"] },
      { id: "new-chat", label: "New chat", keys: ["⌘⇧O"] },
      { id: "toggle-sidebar", label: "Toggle sidebar", keys: ["⌘\\"] },
      { id: "go-home", label: "Home", keys: ["G", "H"], chord: true },
      { id: "go-library", label: "Library", keys: ["G", "L"], chord: true },
      { id: "go-brain", label: "Brain", keys: ["G", "B"], chord: true },
    ],
  },
  {
    id: "preferences",
    title: "Preferences & Help",
    items: [
      { id: "settings", label: "Settings", keys: ["⌘,"] },
      { id: "shortcuts", label: "Keyboard shortcuts", keys: ["?"] },
    ],
  },
  {
    id: "chat",
    title: "Chat",
    items: [
      {
        id: "stop-stream",
        label: "Stop streaming / Cancel voice",
        keys: ["Esc"],
      },
      { id: "steer-next", label: "Steer next step", keys: ["⌘↵"] },
    ],
  },
];

function ShortcutKeyCombo({ entry }: { readonly entry: ShortcutEntry }) {
  return (
    <span className="iris-shortcuts-keys">
      {entry.keys.map((key, idx) => (
        <span key={`${entry.id}-${key}`} className="iris-shortcuts-key-part">
          {idx > 0 && entry.chord === true ? (
            <span className="iris-shortcuts-then">then</span>
          ) : null}
          <kbd className="iris-kbd">{key}</kbd>
        </span>
      ))}
    </span>
  );
}

export function ShortcutsDialog({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const groupPrefix = useId();
  const titleId = useId();

  return (
    <SheetModalDialog
      open={open}
      title="Keyboard Shortcuts"
      titleId={titleId}
      closeLabel="Close keyboard shortcuts"
      className="iris-sheet-modal iris-shortcuts-dialog"
      bodyClassName="iris-dialog-body iris-shortcuts-body"
      onClose={onClose}
    >
      {SHORTCUT_GROUPS.map((group) => {
        const headingId = `${groupPrefix}-${group.id}`;
        return (
          <section
            key={group.id}
            className="iris-shortcuts-group"
            aria-labelledby={headingId}
          >
            <h2 id={headingId} className="iris-shortcuts-group-title">
              {group.title}
            </h2>
            <ul className="iris-shortcuts-list">
              {group.items.map((entry) => (
                <li key={entry.id} className="iris-shortcuts-row">
                  <span className="iris-shortcuts-label">{entry.label}</span>
                  <ShortcutKeyCombo entry={entry} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </SheetModalDialog>
  );
}
