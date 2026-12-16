import { useSyncExternalStore } from "react";

export type QuickCreateDraft = {
  readonly teamKey?: "SJ" | "AI" | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly urgency?: "high" | "medium" | "low" | undefined;
  readonly impact?: "high" | "medium" | "low" | undefined;
  readonly effort?: "xs" | "s" | "m" | "l" | "xl" | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly contextLabel?: string | undefined;
};

type QuickCreateState = {
  readonly open: boolean;
  readonly session: number;
  readonly draft: QuickCreateDraft;
};

const listeners = new Set<() => void>();
let state: QuickCreateState = { open: false, session: 0, draft: {} };

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function openQuickCreateIssue(draft: QuickCreateDraft = {}): void {
  state = { open: true, session: state.session + 1, draft };
  emit();
}

export function closeQuickCreateIssue(): void {
  if (!state.open) return;
  state = { open: false, session: state.session, draft: {} };
  emit();
}

export function useQuickCreateIssueState(): QuickCreateState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
    () => state,
  );
}
