import { useSyncExternalStore } from "react";

type AnnouncementState = {
  readonly polite: string;
  readonly assertive: string;
};

let current: AnnouncementState = { polite: "", assertive: "" };
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Announces status milestones to centralized live regions mounted outside
 * `<main>` and any modal/inert subtree. Never call for raw streaming tokens.
 */
export function announceStatus(
  message: string,
  priority: "polite" | "assertive" = "polite",
): void {
  current =
    priority === "assertive"
      ? { ...current, assertive: "" }
      : { ...current, polite: "" };
  notify();
  setTimeout(() => {
    current =
      priority === "assertive"
        ? { ...current, assertive: message }
        : { ...current, polite: message };
    notify();
  }, 40);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AnnouncementState {
  return current;
}

export function useStatusAnnouncements(): AnnouncementState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
