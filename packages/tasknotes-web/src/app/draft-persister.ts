import type { TaskDraft } from "#workspace/task-draft.ts";

export const DEFAULT_DRAFT_DEBOUNCE_MS = 350;

export type DraftPersisterOptions = {
  save: (id: string, value: TaskDraft) => Promise<void>;
  clear: (id: string) => Promise<void>;
  onSaved?: () => void;
  onError?: (error: unknown) => void;
  delayMs?: number;
};

export type DraftPersister = {
  markStored: () => void;
  schedule: (id: string, value: TaskDraft | null) => void;
  flush: () => Promise<void>;
  dispose: () => void;
};

export function createDraftPersister(
  options: DraftPersisterOptions,
): DraftPersister {
  const delayMs = options.delayMs ?? DEFAULT_DRAFT_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { id: string; value: TaskDraft } | null = null;
  let hasStoredDraft = false;
  let chain: Promise<void> = Promise.resolve();

  function clearTimer(): void {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
      timer = undefined;
    }
  }

  function enqueueOp(op: () => Promise<void>): Promise<void> {
    const previous = chain;
    const next = (async () => {
      await previous;
      try {
        await op();
        options.onSaved?.();
      } catch (error: unknown) {
        options.onError?.(error);
      }
    })();
    chain = next;
    return next;
  }

  function flushNow(): Promise<void> {
    clearTimer();
    const next = pending;
    if (next === null) return chain;
    pending = null;
    hasStoredDraft = true;
    return enqueueOp(() => options.save(next.id, next.value));
  }

  return {
    markStored(): void {
      hasStoredDraft = true;
    },
    schedule(id: string, value: TaskDraft | null): void {
      if (value === null) {
        clearTimer();
        const hadPending = pending !== null;
        pending = null;
        if (!hasStoredDraft && !hadPending) return;
        hasStoredDraft = false;
        void enqueueOp(() => options.clear(id));
        return;
      }
      pending = { id, value };
      clearTimer();
      timer = globalThis.setTimeout(() => {
        void flushNow();
      }, delayMs);
    },
    flush(): Promise<void> {
      return flushNow();
    },
    dispose(): void {
      void flushNow();
    },
  };
}
