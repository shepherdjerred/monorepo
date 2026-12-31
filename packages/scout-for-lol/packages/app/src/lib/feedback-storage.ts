/**
 * Per-user feedback-prompt flags, keyed by Scout account in localStorage,
 * following the same convention as onboarding-storage.
 *
 * Dismissal is remembered so the prompt is asked once and then never again —
 * the in-app equivalent of the DM message budget.
 */
function dismissedKey(userId: string): string {
  return `scout_feedback_dismissed_${userId}`;
}

function submittedKey(userId: string): string {
  return `scout_feedback_submitted_${userId}`;
}

function read(key: string): boolean {
  return globalThis.window.localStorage.getItem(key) === "true";
}

function write(key: string): void {
  globalThis.window.localStorage.setItem(key, "true");
}

export function isFeedbackDismissed(userId: string): boolean {
  return read(dismissedKey(userId)) || read(submittedKey(userId));
}

export function markFeedbackDismissed(userId: string): void {
  write(dismissedKey(userId));
}

export function markFeedbackSubmitted(userId: string): void {
  write(submittedKey(userId));
}
