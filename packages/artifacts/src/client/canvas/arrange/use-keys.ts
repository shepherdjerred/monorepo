import { useEffect } from "react";
import { isTypingTarget, useShortcuts } from "#client/shell/shortcuts.ts";
import type { Arrange } from "./use-arrange.ts";

/**
 * The keyboard half of arranging: arrows nudge the selection by 1 px (Shift
 * 10), `[` and `]` step it back and forward in z-order (`{` and `}` to the
 * ends), Delete asks to remove it from the board, and Mod+Z and Shift+Mod+Z
 * undo and redo.
 */
export function useArrangeKeys({
  arrange,
  onDelete,
}: {
  readonly arrange: Arrange;
  /** Asks the reviewer to confirm removing the selection. */
  readonly onDelete: () => void;
}): void {
  const { nudge, order, undo, redo } = arrange;
  const arrow = (dx: number, dy: number) => (event: KeyboardEvent) => {
    nudge(dx, dy, event.shiftKey);
  };
  useShortcuts([
    { key: "ArrowLeft", run: arrow(-1, 0) },
    { key: "ArrowRight", run: arrow(1, 0) },
    { key: "ArrowUp", run: arrow(0, -1) },
    { key: "ArrowDown", run: arrow(0, 1) },
    {
      key: "[",
      run: () => {
        order("backward");
      },
    },
    {
      key: "]",
      run: () => {
        order("forward");
      },
    },
    {
      key: "{",
      run: () => {
        order("back");
      },
    },
    {
      key: "}",
      run: () => {
        order("front");
      },
    },
    { key: "Delete", run: onDelete },
    { key: "Backspace", run: onDelete },
  ]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.altKey || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      const isZ =
        event.key.toLowerCase() === "z" ||
        (event.ctrlKey && event.key === "\u{1A}");
      if (!isZ) return;
      // In a text field Mod+Z is the field's own undo.
      if (isTypingTarget(event.target)) return;
      if (
        document.querySelector(
          'dialog[open], [role="dialog"][data-open]:not([data-ending-style]):not([data-closed])',
        ) !== null
      )
        return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
    globalThis.addEventListener("keydown", onKey, true);
    return () => {
      globalThis.removeEventListener("keydown", onKey, true);
    };
  }, [undo, redo]);
}
