import { createShortcutRegistry } from "@shepherdjerred/console-ui";
import { useEffect, useRef } from "react";

export type Binding = {
  /** `KeyboardEvent.key`; letters compare case-insensitively. */
  readonly key: string;
  /**
   * A letter with Shift held is a different key: a binding fires for it only
   * when it says `shift: true`, and a plain letter binding does not fire for it.
   */
  readonly shift?: boolean;
  readonly run: (event: KeyboardEvent) => void;
};

/** True when typing, not commanding: a field, a select, or editable text. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null;
  return (
    element !== null &&
    (element.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName))
  );
}

/** A control that already does something with Enter; the page must not steal the key. */
function isActivatable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("a[href], button, summary, [role='button']") !== null
  );
}

/** The parts of a key event that decide whether a binding fires. */
export type KeyInput = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey"
> &
  Partial<Pick<KeyboardEvent, "shiftKey">>;

export function matches(binding: Binding, event: KeyInput): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const letter = /^[a-z]$/iu.test(binding.key);
  if (letter && (event.shiftKey === true) !== (binding.shift === true))
    return false;
  return binding.key.length === 1
    ? event.key.toLowerCase() === binding.key.toLowerCase()
    : event.key === binding.key;
}

const stack: { current: readonly Binding[] }[] = [];

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  const escape = event.key === "Escape";
  // Typing and open modals own the keyboard, except that Escape still reaches
  // the page when a field has focus (to leave comment mode).
  if (!escape && isTypingTarget(event.target)) return;
  if (event.key === "Enter" && isActivatable(event.target)) return;
  // An open modal owns every key, Escape included: it closes itself.
  if (document.querySelector("dialog[open]") !== null) return;
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const entry = stack[index];
    const binding = entry?.current.find((candidate) =>
      matches(candidate, event),
    );
    if (binding !== undefined) {
      event.preventDefault();
      binding.run(event);
      return;
    }
  }
}

let listening = false;

/**
 * Registers key bindings while the caller is mounted. The most recently
 * mounted binding for a key wins, so a page overrides the shell.
 */
export function useShortcuts(bindings: readonly Binding[]): void {
  const holder = useRef<{ current: readonly Binding[] }>({ current: bindings });
  holder.current.current = bindings;
  useEffect(() => {
    const entry = holder.current;
    stack.push(entry);
    if (!listening) {
      document.addEventListener("keydown", onKeyDown);
      listening = true;
    }
    return () => {
      stack.splice(stack.indexOf(entry), 1);
      if (stack.length === 0) {
        document.removeEventListener("keydown", onKeyDown);
        listening = false;
      }
    };
  }, []);
}

/**
 * Display registry for `@shepherdjerred/console-ui`'s `ShortcutSheet`.
 * Key dispatch stays in `useShortcuts` and the canvas/focused hooks, so this
 * registry attaches no DOM listener (`target: null`).
 */
export const artifactsShortcutRegistry = createShortcutRegistry({
  target: null,
  groups: ["Canvas", "Review", "Focused view", "Global"],
});

artifactsShortcutRegistry.register([
  {
    id: "canvas-zoom-presets",
    keys: "1",
    description: "Fit all, fit the selection, 100%",
    group: "Canvas",
    sheet: { keys: "1 2 0", description: "Fit all, fit the selection, 100%" },
  },
  {
    id: "canvas-zoom-in",
    keys: "+",
    description: "Zoom in",
    group: "Canvas",
  },
  {
    id: "canvas-zoom-out",
    keys: "-",
    description: "Zoom out",
    group: "Canvas",
  },
  {
    id: "canvas-pan-select",
    keys: "v",
    description: "Select tool, hand tool, or hold Space and drag to pan",
    group: "Canvas",
    sheet: {
      keys: "v h Space",
      description: "Select tool, hand tool, or hold Space and drag to pan",
    },
  },
  {
    id: "canvas-draw-tools",
    keys: "t",
    description:
      "Text, sticky, pen, box, arrow and line tools (Shift keeps the tool)",
    group: "Canvas",
    sheet: {
      keys: "t s p b a l",
      description:
        "Text, sticky, pen, box, arrow and line tools (Shift keeps the tool)",
    },
  },
  {
    id: "canvas-nudge",
    keys: "ArrowUp",
    description: "Nudge the selection 1 px (Shift: 10 px)",
    group: "Canvas",
    sheet: {
      keys: "ArrowUp ArrowDown ArrowLeft ArrowRight",
      description: "Nudge the selection 1 px (Shift: 10 px)",
    },
  },
  {
    id: "canvas-order",
    keys: "[",
    description: "Send the selection back or forward",
    group: "Canvas",
    sheet: { keys: "[ ]", description: "Send the selection back or forward" },
  },
  {
    id: "canvas-delete",
    keys: "Delete",
    description: "Remove the selection from the board",
    group: "Canvas",
  },
  {
    id: "canvas-undo",
    keys: "Mod+Z",
    description: "Undo (Shift to redo)",
    group: "Canvas",
  },
  {
    id: "review-comments-panel",
    keys: "Shift+C",
    description: "Show or hide the comments panel",
    group: "Review",
  },
  {
    id: "review-comment-mode",
    keys: "c",
    description: "Comment mode: click to place a pin",
    group: "Review",
  },
  {
    id: "review-interact",
    keys: "Enter",
    description: "Interact with the selected frame",
    group: "Review",
  },
  {
    id: "review-escape",
    keys: "Escape",
    description: "Leave the frame, comment mode, or a draft",
    group: "Review",
  },
  {
    id: "review-full-size",
    keys: "f",
    description: "Open the selected frame full size",
    group: "Review",
  },
  {
    id: "review-threads",
    keys: "j",
    description: "Next and previous thread",
    group: "Review",
    sheet: { keys: "j k", description: "Next and previous thread" },
  },
  {
    id: "review-reply",
    keys: "r",
    description: "Reply to the selected thread",
    group: "Review",
  },
  {
    id: "review-resolve",
    keys: "e",
    description: "Resolve or reopen the selected thread",
    group: "Review",
  },
  {
    id: "focused-version",
    keys: "]",
    description: "Previous and next version",
    group: "Focused view",
    sheet: { keys: "[ ]", description: "Previous and next version" },
  },
  {
    id: "focused-option",
    keys: ",",
    description: "Previous and next option on the board",
    group: "Focused view",
    sheet: {
      keys: ", .",
      description: "Previous and next option on the board",
    },
  },
  {
    id: "focused-diff",
    keys: "d",
    description: "Toggle version diff",
    group: "Focused view",
  },
  {
    id: "global-palette",
    keys: "Mod+K",
    description: "Open command palette",
    group: "Global",
  },
  {
    id: "global-shortcuts",
    keys: "?",
    description: "Show keyboard shortcuts",
    group: "Global",
  },
]);
