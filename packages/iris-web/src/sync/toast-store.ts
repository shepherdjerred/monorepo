import { useSyncExternalStore } from "react";

export const MAX_ACTIVE_TOASTS = 3;
export const DEFAULT_TOAST_DURATION_MS = 4500;
export const ACTION_TOAST_DURATION_MS = 6500;

export type ToastTone = "default" | "success" | "danger";

export type ToastInput = {
  readonly message: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly tone?: ToastTone;
  readonly durationMs?: number;
};

export type ToastItem = ToastInput & {
  readonly id: string;
  readonly createdAt: number;
};

type ToastRecord = {
  readonly item: ToastItem;
  remainingMs: number;
  timerStartedAt: number | null;
  timerId: ReturnType<typeof setTimeout> | null;
  paused: boolean;
  actionExecuted: boolean;
};

const EMPTY_TOASTS: readonly ToastItem[] = [];
const records = new Map<string, ToastRecord>();
const listeners = new Set<() => void>();
let snapshot: readonly ToastItem[] = EMPTY_TOASTS;
let nextToastSeq = 1;

function notify(): void {
  snapshot =
    records.size === 0
      ? EMPTY_TOASTS
      : Array.from(records.values(), (entry) => entry.item);
  for (const listener of listeners) {
    listener();
  }
}

function clearRecordTimer(record: ToastRecord): void {
  if (record.timerId !== null) {
    clearTimeout(record.timerId);
    record.timerId = null;
  }
  record.timerStartedAt = null;
}

function startRecordTimer(record: ToastRecord): void {
  if (record.paused || record.timerId !== null) return;
  if (!Number.isFinite(record.remainingMs)) return;
  if (record.remainingMs <= 0) {
    dismissToast(record.item.id);
    return;
  }
  const { id } = record.item;
  record.timerStartedAt = Date.now();
  record.timerId = setTimeout(() => {
    record.timerId = null;
    record.timerStartedAt = null;
    dismissToast(id);
  }, record.remainingMs);
}

function resolveDurationMs(input: ToastInput): number {
  if (input.durationMs !== undefined) {
    return input.durationMs;
  }
  return input.actionLabel !== undefined && input.actionLabel !== ""
    ? ACTION_TOAST_DURATION_MS
    : DEFAULT_TOAST_DURATION_MS;
}

export function pushToast(input: ToastInput): string {
  const id = `iris-toast-${String(nextToastSeq)}`;
  nextToastSeq += 1;

  const createdAt = Date.now();
  const durationMs = resolveDurationMs(input);
  const rawOnAction = input.onAction;

  const record: ToastRecord = {
    item: {
      id,
      createdAt,
      message: input.message,
      durationMs,
      ...(input.actionLabel === undefined
        ? {}
        : { actionLabel: input.actionLabel }),
      ...(input.tone === undefined ? {} : { tone: input.tone }),
      ...(rawOnAction === undefined
        ? {}
        : {
            onAction: () => {
              if (record.actionExecuted) return;
              record.actionExecuted = true;
              dismissToast(id);
              rawOnAction();
            },
          }),
    },
    remainingMs: durationMs,
    timerStartedAt: null,
    timerId: null,
    paused: false,
    actionExecuted: false,
  };

  while (records.size >= MAX_ACTIVE_TOASTS) {
    const oldestKey = records.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = records.get(oldestKey);
    if (oldest !== undefined) clearRecordTimer(oldest);
    records.delete(oldestKey);
  }

  records.set(id, record);
  if (Number.isFinite(durationMs) && durationMs > 0) {
    startRecordTimer(record);
  }
  notify();
  return id;
}

export function dismissToast(id: string): void {
  const record = records.get(id);
  if (record === undefined) return;
  clearRecordTimer(record);
  records.delete(id);
  notify();
}

export function pauseToast(id: string): void {
  const record = records.get(id);
  if (record === undefined || record.paused) return;
  record.paused = true;
  if (record.timerStartedAt !== null) {
    const elapsed = Math.max(0, Date.now() - record.timerStartedAt);
    record.remainingMs = Math.max(0, record.remainingMs - elapsed);
  }
  clearRecordTimer(record);
}

export function resumeToast(id: string): void {
  const record = records.get(id);
  if (record === undefined || !record.paused) return;
  record.paused = false;
  startRecordTimer(record);
}

export function clearToasts(): void {
  if (records.size === 0) return;
  for (const record of records.values()) {
    clearRecordTimer(record);
  }
  records.clear();
  notify();
}

export function getToastsSnapshot(): readonly ToastItem[] {
  return snapshot;
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useToasts(): readonly ToastItem[] {
  return useSyncExternalStore(
    subscribeToasts,
    getToastsSnapshot,
    getToastsSnapshot,
  );
}
