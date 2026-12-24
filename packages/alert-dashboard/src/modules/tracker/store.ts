import { useSyncExternalStore } from "react";

import type { TrackerIssue } from "./contract.ts";

export type QuickCreateDraft = {
  readonly teamKey?: "SJ" | "AI" | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly urgency?: "high" | "medium" | "low" | undefined;
  readonly impact?: "high" | "medium" | "low" | undefined;
  readonly effort?: "xs" | "s" | "m" | "l" | "xl" | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly contextLabel?: string | undefined;
  /** Records the new issue on the page that opened the dialog. */
  readonly onCreated?: ((issue: TrackerIssue) => Promise<void>) | undefined;
};

type QuickCreateState = {
  readonly open: boolean;
  readonly session: number;
  readonly draft: QuickCreateDraft;
  /** A request is running, so the dialog stays open to show how it ends. */
  readonly busy: boolean;
};

const HOLD_LIMIT_MS = 15_000;

const listeners = new Set<() => void>();
let state: QuickCreateState = {
  open: false,
  session: 0,
  draft: {},
  busy: false,
};

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function openQuickCreateIssue(draft: QuickCreateDraft = {}): void {
  if (state.busy) return;
  state = { open: true, session: state.session + 1, draft, busy: false };
  emit();
}

export function closeQuickCreateIssue(): void {
  if (!state.open || state.busy) return;
  state = { open: false, session: state.session, draft: {}, busy: false };
  emit();
}

function setBusy(busy: boolean): void {
  state = { ...state, busy };
  emit();
}

/** A held request that got no answer in time, so it may still have worked. */
export class LateAnswerError extends Error {}

/**
 * Keeps the dialog open until `work` settles, so closing it cannot hide a
 * failure. Fails with `lateMessage` when there is no answer in time, so an
 * unanswered request cannot hold the dialog for good.
 */
export async function holdQuickCreateOpen<T>(
  work: Promise<T>,
  lateMessage: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  setBusy(true);
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new LateAnswerError(lateMessage));
        }, HOLD_LIMIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    setBusy(false);
  }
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
