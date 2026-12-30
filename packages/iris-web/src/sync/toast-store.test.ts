import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTION_TOAST_DURATION_MS,
  clearToasts,
  DEFAULT_TOAST_DURATION_MS,
  dismissToast,
  getToastsSnapshot,
  MAX_ACTIVE_TOASTS,
  pauseToast,
  pushToast,
  resumeToast,
  subscribeToasts,
} from "#src/sync/toast-store.ts";

describe("toast-store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T00:00:00.000Z"));
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.useRealTimers();
  });

  it("pushes toasts with unique ids, metadata, and notifies subscribers", () => {
    const listener = vi.fn();
    const unsub = subscribeToasts(listener);

    const id = pushToast({ message: "Pinned chat", tone: "success" });
    expect(id).toMatch(/^iris-toast-\d+$/u);
    expect(listener).toHaveBeenCalledTimes(1);

    const toasts = getToastsSnapshot();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.id).toBe(id);
    expect(toasts[0]?.message).toBe("Pinned chat");
    expect(toasts[0]?.tone).toBe("success");
    expect(toasts[0]?.durationMs).toBe(DEFAULT_TOAST_DURATION_MS);
    expect(toasts[0]?.createdAt).toBe(Date.now());

    unsub();
  });

  it("auto-dismisses standard toasts after 4500ms and action toasts after 6500ms", () => {
    pushToast({ message: "Renamed chat" });
    pushToast({
      message: 'Archived "Sprint Plan"',
      actionLabel: "Undo",
      onAction: () => {
        // No-op undo callback.
      },
    });

    vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS - 1);
    expect(getToastsSnapshot()).toHaveLength(2);

    vi.advanceTimersByTime(1);
    expect(getToastsSnapshot().map((t) => t.message)).toEqual([
      'Archived "Sprint Plan"',
    ]);

    vi.advanceTimersByTime(
      ACTION_TOAST_DURATION_MS - DEFAULT_TOAST_DURATION_MS - 1,
    );
    expect(getToastsSnapshot()).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(getToastsSnapshot()).toHaveLength(0);
  });

  it("preserves remaining duration across pauseToast and resumeToast cycles", () => {
    const id = pushToast({ message: "Deleted chat", durationMs: 4500 });

    vi.advanceTimersByTime(2000);
    pauseToast(id);
    // Repeated pause calls are idempotent.
    pauseToast(id);

    vi.advanceTimersByTime(15_000);
    expect(getToastsSnapshot()).toHaveLength(1);

    resumeToast(id);
    // Repeated resume calls are idempotent.
    resumeToast(id);

    vi.advanceTimersByTime(1500);
    expect(getToastsSnapshot()).toHaveLength(1);

    // Pause a second time with 1000ms left.
    pauseToast(id);
    vi.advanceTimersByTime(10_000);
    expect(getToastsSnapshot()).toHaveLength(1);

    resumeToast(id);
    vi.advanceTimersByTime(999);
    expect(getToastsSnapshot()).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(getToastsSnapshot()).toHaveLength(0);
  });

  it("executes Undo onAction at most once and immediately dismisses the toast", () => {
    const onUndo = vi.fn();
    pushToast({
      message: 'Archived "Ideas"',
      actionLabel: "Undo",
      onAction: onUndo,
    });

    const toast = getToastsSnapshot()[0];
    expect(toast?.actionLabel).toBe("Undo");
    expect(typeof toast?.onAction).toBe("function");

    toast?.onAction?.();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(getToastsSnapshot()).toHaveLength(0);

    // Calling again (e.g. double-click) must not re-run the Undo callback.
    toast?.onAction?.();
    expect(onUndo).toHaveBeenCalledTimes(1);

    // Advancing past original duration causes no errors or extra calls.
    vi.advanceTimersByTime(ACTION_TOAST_DURATION_MS * 2);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("enforces max 3 active toasts by evicting the oldest toast", () => {
    expect(MAX_ACTIVE_TOASTS).toBe(3);

    const id1 = pushToast({ message: "Toast 1", durationMs: 10_000 });
    const id2 = pushToast({ message: "Toast 2", durationMs: 10_000 });
    const id3 = pushToast({ message: "Toast 3", durationMs: 10_000 });
    expect(getToastsSnapshot().map((t) => t.id)).toEqual([id1, id2, id3]);

    const id4 = pushToast({ message: "Toast 4", durationMs: 10_000 });
    expect(getToastsSnapshot().map((t) => t.id)).toEqual([id2, id3, id4]);

    const id5 = pushToast({ message: "Toast 5", durationMs: 10_000 });
    expect(getToastsSnapshot().map((t) => t.id)).toEqual([id3, id4, id5]);
  });

  it("dismisses individual toasts and clears all pending timers on clearToasts", () => {
    const id1 = pushToast({ message: "One" });
    const id2 = pushToast({ message: "Two" });

    dismissToast(id1);
    expect(getToastsSnapshot().map((t) => t.id)).toEqual([id2]);

    // Dismissing an unknown id is a safe no-op.
    dismissToast("missing-toast");
    expect(getToastsSnapshot().map((t) => t.id)).toEqual([id2]);

    clearToasts();
    expect(getToastsSnapshot()).toHaveLength(0);
    vi.advanceTimersByTime(ACTION_TOAST_DURATION_MS);
    expect(getToastsSnapshot()).toHaveLength(0);
  });
});
