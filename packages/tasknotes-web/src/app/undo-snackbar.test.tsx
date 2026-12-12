import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createAutoDismissTimer,
  DEFAULT_UNDO_AUTO_DISMISS_MS,
  isUndoShortcutEvent,
  UndoSnackbar,
} from "./undo-snackbar.tsx";

function noop(): void {
  // intentionally empty
}

afterEach(() => {
  vi.useRealTimers();
});

describe("floating undo snackbar", () => {
  test("auto-dismisses after 6s and pauses on hover or keyboard focus", () => {
    vi.useFakeTimers();
    let dismissed = 0;
    const timer = createAutoDismissTimer(DEFAULT_UNDO_AUTO_DISMISS_MS, () => {
      dismissed += 1;
    });

    timer.start();
    vi.advanceTimersByTime(2000);
    expect(dismissed).toBe(0);

    // Pause (hover or focus) freezes the remaining 4000ms indefinitely.
    timer.pause();
    expect(timer.remaining()).toBe(4000);
    vi.advanceTimersByTime(20_000);
    expect(dismissed).toBe(0);

    // Resume runs only the remaining 4000ms.
    timer.resume();
    vi.advanceTimersByTime(3999);
    expect(dismissed).toBe(0);
    vi.advanceTimersByTime(1);
    expect(dismissed).toBe(1);
  });

  test("resets the 6s timer when a newer undo action replaces the previous one", () => {
    vi.useFakeTimers();
    let dismissed = 0;
    const timer = createAutoDismissTimer(DEFAULT_UNDO_AUTO_DISMISS_MS, () => {
      dismissed += 1;
    });

    timer.start();
    vi.advanceTimersByTime(5000);
    timer.reset();
    vi.advanceTimersByTime(5999);
    expect(dismissed).toBe(0);
    vi.advanceTimersByTime(1);
    expect(dismissed).toBe(1);
  });

  test("Cmd/Ctrl+Z triggers undo unless focused in an editable input or modal", () => {
    const base = {
      key: "z",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
    };

    expect(isUndoShortcutEvent({ ...base, target: { tagName: "BODY" } })).toBe(
      true,
    );
    expect(
      isUndoShortcutEvent({
        ...base,
        metaKey: false,
        ctrlKey: true,
        target: { tagName: "INPUT", type: "checkbox" },
      }),
    ).toBe(true);

    // Editable fields and modifiers must NOT trigger snackbar undo.
    expect(
      isUndoShortcutEvent({
        ...base,
        target: { tagName: "INPUT", type: "text" },
      }),
    ).toBe(false);
    expect(
      isUndoShortcutEvent({ ...base, target: { tagName: "TEXTAREA" } }),
    ).toBe(false);
    expect(
      isUndoShortcutEvent({ ...base, target: { tagName: "SELECT" } }),
    ).toBe(false);
    expect(
      isUndoShortcutEvent({
        ...base,
        target: { tagName: "DIV", isContentEditable: true },
      }),
    ).toBe(false);
    expect(
      isUndoShortcutEvent({
        ...base,
        shiftKey: true,
        target: { tagName: "BODY" },
      }),
    ).toBe(false);
    expect(
      isUndoShortcutEvent({ ...base, target: { tagName: "BODY" } }, true),
    ).toBe(false);
  });

  test("renders floating pill markup with Undo and Dismiss controls", () => {
    const html = renderToStaticMarkup(
      <UndoSnackbar
        undo={{
          label: "Task completed",
          commands: [{ type: "TaskUncomplete", args: { id: "t-1" } }],
        }}
        onUndo={noop}
        onDismiss={noop}
      />,
    );
    expect(html).toContain('class="undo-bar"');
    expect(html).toContain('role="status"');
    expect(html).toContain("Task completed");
    expect(html).toContain("Undo");
    expect(html).toContain('aria-label="Dismiss"');
  });
});
