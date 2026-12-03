import { toast } from "@shepherdjerred/console-ui";
import { feedback } from "#client/feedback/index.ts";

/*
 * Tracker's toasts are console-ui's (`ToastProvider` in the shell), with
 * Tracker's sound and haptic cues on failures and undos. Toasts are the
 * app's live region for outcomes; the live-update announcer is the only
 * other one.
 */

/**
 * Confirm an outcome. An `action` offers one follow-up, such as opening
 * what was just created.
 */
export function notify(
  title: string,
  action?: { label: string; run: () => void },
) {
  return toast.notify(title, action === undefined ? {} : { action });
}

/**
 * Report a failure; announced assertively and shown for longer. It buzzes
 * as the outcome of something this person did; `quiet` keeps it silent for
 * failures they did not cause, such as a broken live update.
 */
export function notifyError(title: string, options: { quiet?: boolean } = {}) {
  if (options.quiet !== true) {
    feedback("error");
  }
  return toast.error(title);
}

/**
 * Confirm an outcome and offer to undo it for as long as the toast shows;
 * ⌘Z runs the newest offer (`toast.undoLatest`). `expire` runs when the
 * toast goes away without Undo having been used.
 */
export function notifyUndo(
  title: string,
  actions: { undo: () => void; expire?: () => void },
) {
  return toast.undo(title, {
    undo: () => {
      feedback("undo");
      actions.undo();
    },
    ...(actions.expire === undefined ? {} : { expire: actions.expire }),
  });
}

export function dismissToast(id: string) {
  toast.dismiss(id);
}
