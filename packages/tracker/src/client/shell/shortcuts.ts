import { useCallback, useRef } from "react";
import {
  createShortcutRegistry,
  type Shortcut as RegistryShortcut,
} from "@shepherdjerred/console-ui";

export type ShortcutGroup =
  | "General"
  | "Navigation"
  | "Issue"
  | "Selection"
  | "Editor";

export type Shortcut = {
  /** The shell action it runs; its name is also its palette hint lookup. */
  action: string;
  /** console-ui's shortcut syntax: `"c"`, `"P"` (Shift+P), `"g i"`, `"Mod+K"`. */
  binding: string;
  description: string;
  group: ShortcutGroup;
  /** Also while typing in a field. */
  anywhere?: boolean;
  /** Listed for reference; the dialog or editor it belongs to handles it. */
  local?: boolean;
  /**
   * How the help sheet lists it, when one line stands for a family of
   * shortcuts; `false` leaves it to the line that does.
   */
  sheet?: false | { keys: string; description: string };
};

/**
 * Every keyboard shortcut. The handler and the help sheet both read this
 * list, through console-ui's shortcut registry, so what the sheet says is
 * what the keys do. Only the chords listed here are taken from the browser;
 * copy, paste, select-all in a field and browser navigation are left alone.
 */
export const shortcuts: readonly Shortcut[] = [
  {
    action: "palette",
    binding: "Mod+K",
    description: "Search and commands",
    group: "General",
    anywhere: true,
  },
  { action: "c", binding: "c", description: "Create issue", group: "General" },
  {
    action: "C",
    binding: "C",
    description: "Create issue in this view, filled in from it",
    group: "General",
  },
  { action: "/", binding: "/", description: "Search issues", group: "General" },
  { action: "f", binding: "f", description: "Filter issues", group: "General" },
  {
    action: "undo",
    binding: "Mod+Z",
    description: "Undo the last change",
    group: "General",
  },
  {
    action: "Escape",
    binding: "Escape",
    description: "Close overlay, clear selection or go back",
    group: "General",
  },
  {
    action: "?",
    binding: "?",
    description: "Keyboard shortcuts",
    group: "General",
  },
  { action: "j", binding: "j", description: "Next issue", group: "Navigation" },
  {
    action: "k",
    binding: "k",
    description: "Previous issue",
    group: "Navigation",
  },
  {
    action: "Enter",
    binding: "Enter",
    description: "Open focused issue",
    group: "Navigation",
  },
  {
    action: "[",
    binding: "[",
    description: "Previous issue while one is open",
    group: "Navigation",
  },
  {
    action: "]",
    binding: "]",
    description: "Next issue while one is open",
    group: "Navigation",
  },
  {
    action: "gi",
    binding: "g i",
    description: "Go to issues",
    group: "Navigation",
  },
  {
    action: "gb",
    binding: "g b",
    description: "Go to board",
    group: "Navigation",
  },
  {
    action: "gp",
    binding: "g p",
    description: "Go to projects",
    group: "Navigation",
  },
  {
    action: "ga",
    binding: "g a",
    description: "Go to activity",
    group: "Navigation",
  },
  {
    action: "gm",
    binding: "g m",
    description: "Go to my issues",
    group: "Navigation",
  },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((number): Shortcut => ({
    action: `view${String(number)}`,
    binding: `g ${String(number)}`,
    description: `Go to saved view ${String(number)}`,
    group: "Navigation",
    sheet:
      number === 1
        ? { keys: "g 1–9", description: "Go to the first nine saved views" }
        : false,
  })),
  { action: "s", binding: "s", description: "Set status", group: "Issue" },
  { action: "p", binding: "p", description: "Set priority", group: "Issue" },
  { action: "a", binding: "a", description: "Set assignee", group: "Issue" },
  { action: "i", binding: "i", description: "Assign to me", group: "Issue" },
  { action: "l", binding: "l", description: "Set labels", group: "Issue" },
  { action: "P", binding: "P", description: "Set project", group: "Issue" },
  { action: "D", binding: "D", description: "Set due date", group: "Issue" },
  { action: "O", binding: "O", description: "Add sub-issue", group: "Issue" },
  { action: "v", binding: "v", description: "Vote", group: "Issue" },
  {
    action: "e",
    binding: "e",
    description: "Edit description",
    group: "Issue",
  },
  {
    action: "copyId",
    binding: "Mod+.",
    description: "Copy issue ID",
    group: "Issue",
  },
  {
    action: "copyLink",
    binding: "Mod+Shift+,",
    description: "Copy issue link",
    group: "Issue",
  },
  {
    action: "x",
    binding: "x",
    description: "Select focused issue",
    group: "Selection",
  },
  {
    action: "J",
    binding: "J",
    description: "Extend selection down",
    group: "Selection",
  },
  {
    action: "K",
    binding: "K",
    description: "Extend selection up",
    group: "Selection",
  },
  {
    action: "selectAll",
    binding: "Mod+A",
    description: "Select every loaded issue (in the list)",
    group: "Selection",
  },
  {
    action: "submit",
    binding: "Mod+Enter",
    description: "Create issue, send comment or save",
    group: "Editor",
    local: true,
  },
  {
    action: "submitAndOpen",
    binding: "Mod+Shift+Enter",
    description: "Create issue and open it",
    group: "Editor",
    local: true,
  },
];

export const shortcutGroups: readonly ShortcutGroup[] = [
  "General",
  "Navigation",
  "Issue",
  "Selection",
  "Editor",
];

/** The keys of a shell action, for a menu or palette hint. */
export function shortcutKeys(action: string) {
  return shortcuts.find((shortcut) => shortcut.action === action)?.binding;
}

// Text fields keep their own undo, copy and select-all.
const textField =
  "input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable=true]";
// Focus inside an open menu, listbox or picker list belongs to it. A row's
// own picker control is part of the row, so the row keys still work there.
const keyOwners = `${textField}, select, [role="menu"], [role="listbox"], option`;
const rowLink = "a[data-issue-row]";

/** The element a key press was aimed at, if any (tests have no DOM). */
const elementOf = (target: EventTarget | null) =>
  typeof Element !== "undefined" && target instanceof Element ? target : null;

/** Whether plain keys belong to whatever has focus, not to the app. */
export function ownsKeys(target: EventTarget | null) {
  return elementOf(target)?.closest(keyOwners) != null;
}

/** The peek opens over the list but leaves the list's keys working. */
const peekScope = '[data-picker-scope="peek"]';

let modalOpen = false;

/** A dialog other than the peek owns the keyboard; one animating closed is inert. */
function blocked() {
  return (
    modalOpen ||
    document.querySelector(
      `[role="dialog"]:not([inert]):not(:has(${peekScope}))`,
    ) !== null
  );
}

const onRow = (target: EventTarget | null) =>
  elementOf(target)?.closest(rowLink) != null;

/**
 * The registry entries for `shortcuts`, each running its shell action:
 * `handle` reports whether the key did something; only then is the
 * browser's own handling suppressed. On a row, the arrow keys step through
 * the list as J and K do.
 */
export function shortcutEntries(
  handle: (action: string) => boolean,
): RegistryShortcut[] {
  return [
    ...shortcuts.map((shortcut) => ({
      id: shortcut.action,
      keys: shortcut.binding,
      description: shortcut.description,
      group: shortcut.group,
      ...(shortcut.anywhere === true ? { anywhere: true } : {}),
      ...(shortcut.sheet === undefined ? {} : { sheet: shortcut.sheet }),
      ...(shortcut.local === true
        ? {}
        : { run: () => handle(shortcut.action) }),
    })),
    ...(
      [
        ["ArrowDown", "j"],
        ["ArrowUp", "k"],
      ] as const
    ).map(([keys, action]) => ({
      id: `row-${action}`,
      keys,
      description: action === "j" ? "Next issue" : "Previous issue",
      group: "Navigation",
      sheet: false as const,
      run: (event: { target: EventTarget | null }) =>
        onRow(event.target) && handle(action),
    })),
  ];
}

export const shortcutRegistry = createShortcutRegistry({
  groups: shortcutGroups,
  isBlocked: blocked,
  ownsKeys,
});

/**
 * Keyboard shortcuts for the whole app while the shell is mounted, as
 * `shortcuts` lists them. Plain keys wait while `overlay` is open.
 */
export function useShortcuts(
  action: (name: string) => boolean,
  overlay: boolean,
) {
  const current = useRef(action);
  current.current = action;
  modalOpen = overlay;
  return useCallback((element: HTMLDivElement | null) => {
    if (element === null) {
      return;
    }
    return shortcutRegistry.register(
      shortcutEntries((name) => current.current(name)),
    );
  }, []);
}
