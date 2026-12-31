import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
  isTransientEvent,
  reconcileMessage,
} from "@shepherdjerred/iris-protocol/reducer";
import type { SseConnectionState } from "#src/sync/sse-leader.ts";
import type { UploadedAttachment } from "#src/sync/uploads.ts";

export const MAX_CACHED_SESSIONS = 24;

export type QueuedPrompt = {
  readonly id: string;
  readonly text: string;
  readonly attachments?: readonly UploadedAttachment[];
  readonly createdAt: string;
};
export type HydrateInput = {
  readonly messages: readonly IrisMessage[];
  readonly highestSeq: number;
  readonly activeStreamId: string | null;
  readonly queuedSteers?: readonly QueuedSteerItem[];
  readonly pendingQuestion?: ReducerState["pendingQuestion"];
  readonly plan?: ReducerState["plan"];
  readonly researchWorkers?: ReducerState["researchWorkers"];
};
type ReducerState = ReturnType<typeof createInitialSessionStreamState>;
export type QueuedSteerItem = ReducerState["queuedSteers"][number];
export type SessionStreamSnapshot = {
  readonly sessionId: string;
  readonly stream: ReducerState;
  readonly connectionState: SseConnectionState;
  readonly pendingQueue: readonly QueuedPrompt[];
  readonly queuePaused: boolean;
  readonly selectedBranches: Readonly<Record<string, string>>;
  readonly lastRunError: string | null;
  readonly pendingApprovalCount: number;
};

export function createOptimisticUserMessage(opts: {
  readonly sessionId: string;
  readonly id: string;
  readonly parentMessageId: string | null;
  readonly seq: number;
  readonly text: string;
  readonly attachments?: readonly UploadedAttachment[];
}) {
  const { sessionId, id, parentMessageId, seq, text, attachments = [] } = opts;
  const now = new Date().toISOString();
  const parts = [
    ...(text.trim() === ""
      ? []
      : [
          {
            type: "text" as const,
            partId: `txt-${id}`,
            text,
            state: "done" as const,
          },
        ]),
    ...attachments.map(({ blobRef, name, mediaType, sizeBytes }) => ({
      type: "file" as const,
      partId: `file-${id}-${blobRef}`,
      name,
      mediaType,
      blobRef,
      sizeBytes,
    })),
  ];
  return {
    id,
    localKey: id,
    clientTempId: id,
    sessionId,
    parentMessageId,
    role: "user" as const,
    source: "web" as const,
    status: "complete" as const,
    createdAt: now,
    updatedAt: now,
    seq,
    parts,
  };
}

/**
 * External vanilla store for one Iris session, batching rapid streaming chunks
 * on `requestAnimationFrame` cadence for `useSyncExternalStore`.
 */
export class SessionStreamStore {
  private snapshot: SessionStreamSnapshot;
  private readonly listeners = new Set<() => void>();
  private rafScheduled = false;
  private pendingEvents: StreamEvent[] = [];
  /** Events that arrived after a missing one. Applying them would lose text. */
  private heldEvents: StreamEvent[] = [];
  private gapListener: (() => void) | null = null;

  constructor(sessionId: string) {
    this.snapshot = {
      sessionId,
      stream: createInitialSessionStreamState(),
      connectionState: "connecting",
      pendingQueue: [],
      queuePaused: false,
      selectedBranches: {},
      lastRunError: null,
      pendingApprovalCount: 0,
    };
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    touchCachedSession(this.snapshot.sessionId, this);
    return () => {
      this.listeners.delete(listener);
      evictIdleSessionsIfNeeded();
    };
  };
  getSnapshot = (): SessionStreamSnapshot => this.snapshot;
  isIdle(): boolean {
    return (
      this.listeners.size === 0 && this.snapshot.stream.activeStreamId === null
    );
  }
  private patch(next: Partial<SessionStreamSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    this.notify();
  }
  private patchStream(
    next: Partial<ReducerState>,
    extra?: Partial<SessionStreamSnapshot>,
  ): void {
    this.patch({ ...extra, stream: { ...this.snapshot.stream, ...next } });
  }
  /** Called once each time events go missing, until `resync` fills the gap. */
  onGap(listener: () => void): () => void {
    this.gapListener = listener;
    if (this.heldEvents.length > 0) listener();
    return () => {
      if (this.gapListener === listener) this.gapListener = null;
    };
  }
  hasGap(): boolean {
    return this.heldEvents.length > 0;
  }
  /** Fill a gap from a server copy fetched after the gap was seen. */
  resync(input: HydrateInput): void {
    this.hydrate(input);
    const held = this.heldEvents;
    this.heldEvents = [];
    if (held.length === 0) return;
    // The copy covers every number the server had saved. A number still missing
    // was never saved, so waiting longer cannot help.
    let next = this.snapshot;
    for (const evt of held) next = reduceEventIntoSnapshot(next, evt);
    this.snapshot = next;
    this.notify();
  }
  hydrate(input: HydrateInput): void {
    touchCachedSession(this.snapshot.sessionId, this);
    this.flushPendingNow();
    const cur = this.snapshot.stream;
    if (
      cur.messages.length > 0 &&
      (input.highestSeq < cur.highestSeq ||
        (input.highestSeq === cur.highestSeq && cur.activeStreamId !== null))
    )
      return;
    let merged = cur.messages;
    for (const msg of input.messages) merged = reconcileMessage(merged, msg);
    const queuedSteers =
      input.queuedSteers ??
      (input.activeStreamId === null ? [] : cur.queuedSteers);
    const newer = input.highestSeq > cur.highestSeq;
    const pick = <T>(c: T | null, n: T | null | undefined) =>
      n === undefined ? c : newer ? n : (c ?? n);
    const rw = input.researchWorkers;
    const researchWorkers =
      rw === undefined || (!newer && cur.researchWorkers.length > 0)
        ? cur.researchWorkers
        : rw;
    this.patchStream({
      messages: merged,
      highestSeq: Math.max(cur.highestSeq, input.highestSeq),
      activeStreamId: input.activeStreamId,
      queuedSteers,
      pendingQuestion: pick(cur.pendingQuestion, input.pendingQuestion),
      plan: pick(cur.plan, input.plan),
      researchWorkers,
    });
    if (input.activeStreamId === null)
      evictIdleSessionsIfNeeded(this.snapshot.sessionId);
  }
  setConnectionState(connectionState: SseConnectionState): void {
    if (this.snapshot.connectionState !== connectionState)
      this.patch({ connectionState });
  }
  setLastRunError(lastRunError: string | null): void {
    if (this.snapshot.lastRunError !== lastRunError)
      this.patch({ lastRunError });
  }
  addOptimisticUserMessage(msg: IrisMessage): void {
    this.patchStream(
      { messages: reconcileMessage(this.snapshot.stream.messages, msg) },
      { lastRunError: null },
    );
  }
  addOptimisticSteer(id: string, text: string): void {
    const trimmed = text.trim();
    const steers = this.snapshot.stream.queuedSteers;
    if (trimmed === "" || steers.some((i) => i.id === id)) return;
    this.patchStream(
      { queuedSteers: [...steers, { id, text: trimmed }] },
      { lastRunError: null },
    );
  }
  removeOptimisticSteer(id: string): void {
    const steers = this.snapshot.stream.queuedSteers;
    if (steers.some((i) => i.id === id))
      this.patchStream({ queuedSteers: steers.filter((i) => i.id !== id) });
  }
  removeOptimisticUserMessage(clientTempId: string): void {
    const msgs = this.snapshot.stream.messages;
    const filtered = msgs.filter((m) => m.id !== clientTempId);
    if (filtered.length !== msgs.length)
      this.patchStream({ messages: filtered });
  }
  enqueuePrompt(
    text: string,
    attachments?: readonly UploadedAttachment[],
  ): QueuedPrompt {
    const item: QueuedPrompt = {
      id: `q-${crypto.randomUUID().slice(0, 8)}`,
      text,
      ...(attachments === undefined || attachments.length === 0
        ? {}
        : { attachments: [...attachments] }),
      createdAt: new Date().toISOString(),
    };
    this.patch({ pendingQueue: [...this.snapshot.pendingQueue, item] });
    return item;
  }
  removeQueuedPrompt(id: string): void {
    this.patch({
      pendingQueue: this.snapshot.pendingQueue.filter((i) => i.id !== id),
    });
  }
  popNextQueuedPrompt(): QueuedPrompt | null {
    if (this.snapshot.queuePaused || this.snapshot.pendingQueue.length === 0)
      return null;
    const [head, ...rest] = this.snapshot.pendingQueue;
    if (head === undefined) return null;
    this.patch({ pendingQueue: rest });
    return head;
  }
  resumeQueue(): void {
    if (this.snapshot.queuePaused) this.patch({ queuePaused: false });
  }
  selectBranch(parentKey: string, messageId: string): void {
    this.patch({
      selectedBranches: {
        ...this.snapshot.selectedBranches,
        [parentKey]: messageId,
      },
    });
  }
  pushStreamEvent(event: StreamEvent): void {
    this.pendingEvents.push(event);
    const highFreq =
      event.type === "text_delta" ||
      event.type === "reasoning_delta" ||
      event.type === "tool_live_chunk" ||
      event.type === "ui_widget_patch";
    if (!highFreq) {
      this.flushPendingNow();
      return;
    }
    if (!this.rafScheduled) {
      this.rafScheduled = true;
      const schedule =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame
          : (cb: () => void) => setTimeout(cb, 0);
      schedule(() => {
        this.rafScheduled = false;
        this.flushPendingNow();
      });
    }
  }
  private flushPendingNow(): void {
    if (this.pendingEvents.length === 0) return;
    const prevActive = this.snapshot.stream.activeStreamId;
    const batch = this.pendingEvents;
    this.pendingEvents = [];
    let next = this.snapshot;
    const hadGap = this.heldEvents.length > 0;
    for (const evt of batch) {
      if (this.mustHold(evt, next.stream.highestSeq)) this.heldEvents.push(evt);
      else next = reduceEventIntoSnapshot(next, evt);
    }
    this.snapshot = next;
    this.notify();
    if (!hadGap && this.heldEvents.length > 0) this.gapListener?.();
    if (prevActive !== null && next.stream.activeStreamId === null)
      evictIdleSessionsIfNeeded();
  }
  private mustHold(evt: StreamEvent, highestSeq: number): boolean {
    if (isTransientEvent(evt) || evt.seq <= highestSeq) return false;
    return this.heldEvents.length > 0 || evt.seq > highestSeq + 1;
  }
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function reduceEventIntoSnapshot(
  prev: SessionStreamSnapshot,
  evt: StreamEvent,
): SessionStreamSnapshot {
  const stream = applyStreamEvent(prev.stream, evt);
  if (evt.type === "run_started")
    return { ...prev, stream, lastRunError: null };
  if (evt.type === "run_aborted" || evt.type === "run_error") {
    return {
      ...prev,
      stream,
      queuePaused: prev.pendingQueue.length > 0 ? true : prev.queuePaused,
      lastRunError: evt.type === "run_error" ? evt.errorText : null,
    };
  }
  if (evt.type === "approval_requested" || evt.type === "approval_resolved") {
    const delta = evt.type === "approval_requested" ? 1 : -1;
    return {
      ...prev,
      stream,
      pendingApprovalCount: Math.max(0, prev.pendingApprovalCount + delta),
    };
  }
  return { ...prev, stream };
}

const sessionStoreCache = new Map<string, SessionStreamStore>();
function touchCachedSession(sid: string, store: SessionStreamStore): void {
  if (sessionStoreCache.get(sid) !== store) return;
  sessionStoreCache.delete(sid);
  sessionStoreCache.set(sid, store);
}
function evictIdleSessionsIfNeeded(protectedId?: string): void {
  if (sessionStoreCache.size <= MAX_CACHED_SESSIONS) return;
  for (const [id, store] of sessionStoreCache) {
    if (sessionStoreCache.size <= MAX_CACHED_SESSIONS) break;
    if (id !== protectedId && store.isIdle()) sessionStoreCache.delete(id);
  }
}
export function hasCachedSession(sessionId: string): boolean {
  return sessionStoreCache.has(sessionId);
}
export function getCachedSessionCount(): number {
  return sessionStoreCache.size;
}
export function clearSessionStoreCache(): void {
  sessionStoreCache.clear();
}
export function getOrCreateSessionStreamStore(
  sessionId: string,
): SessionStreamStore {
  const existing = sessionStoreCache.get(sessionId);
  if (existing !== undefined) {
    touchCachedSession(sessionId, existing);
    return existing;
  }
  const created = new SessionStreamStore(sessionId);
  sessionStoreCache.set(sessionId, created);
  evictIdleSessionsIfNeeded(sessionId);
  return created;
}
