import {
  StreamEventSchema,
  type StreamEvent,
} from "@shepherdjerred/iris-protocol/events";
import { isTransientEvent } from "@shepherdjerred/iris-protocol/reducer";
import { createParser } from "eventsource-parser";

export type SseConnectionState = "connecting" | "open" | "reconnecting";

export type SseLeaderCallbacks = {
  readonly onEvent: (event: StreamEvent) => void;
  readonly onStateChange: (state: SseConnectionState) => void;
};

type BroadcastEnvelope =
  | { readonly kind: "event"; readonly event: StreamEvent }
  | { readonly kind: "state"; readonly state: SseConnectionState }
  | { readonly kind: "hello" };

type WakeReason = "timeout" | "online" | "offline" | "abort";

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;
const RAPID_EOF_WINDOW_MS = 1000;
const MAX_IMMEDIATE_RAPID_EOFS = 3;

function parseEnvelope(raw: unknown): BroadcastEnvelope | null {
  if (typeof raw !== "object" || raw === null || !("kind" in raw)) return null;
  if (raw.kind === "hello") return { kind: "hello" };
  if (raw.kind === "state" && "state" in raw) {
    const st = raw.state;
    if (st === "connecting" || st === "open" || st === "reconnecting") {
      return { kind: "state", state: st };
    }
    return null;
  }
  if (raw.kind === "event" && "event" in raw) {
    const parsed = StreamEventSchema.safeParse(raw.event);
    if (parsed.success) return { kind: "event", event: parsed.data };
  }
  return null;
}

/**
 * Coordinates a single SSE connection per session across all open browser tabs
 * using Web Locks leader election and BroadcastChannel fan-out.
 */
export class SessionSseLeader {
  private readonly sessionId: string;
  private readonly callbacks: SseLeaderCallbacks;
  private readonly getAfterSeq: (() => number) | undefined;
  private readonly abortController = new AbortController();
  private streamAbortController: AbortController | null = null;
  private channel: BroadcastChannel | null = null;
  private lastSeq: number;
  private isLeader = false;
  private currentState: SseConnectionState = "connecting";
  private backoffMs = MIN_BACKOFF_MS;
  private offline = false;
  private silentReconnect = false;
  private rapidEofCount = 0;
  private listeningConnectivity = false;
  private wakeWaiter: ((reason: WakeReason) => void) | null = null;

  constructor(options: {
    readonly sessionId: string;
    readonly afterSeq: number;
    readonly getAfterSeq?: () => number;
    readonly callbacks: SseLeaderCallbacks;
  }) {
    this.sessionId = options.sessionId;
    this.lastSeq = options.afterSeq;
    this.getAfterSeq = options.getAfterSeq;
    this.callbacks = options.callbacks;
  }

  private readonly handleOnline = (): void => {
    this.offline = false;
    this.backoffMs = MIN_BACKOFF_MS;
    this.wakeWaiter?.("online");
  };

  private readonly handleOffline = (): void => {
    this.offline = true;
    this.streamAbortController?.abort();
    if (this.isLeader && !this.isAborted()) {
      this.emitState("reconnecting");
    }
    this.wakeWaiter?.("offline");
  };

  private readonly handleChannelMessage = (
    msg: MessageEvent<unknown>,
  ): void => {
    const envelope = parseEnvelope(msg.data);
    if (envelope === null) return;
    if (envelope.kind === "hello") {
      if (this.isLeader && !this.isAborted()) {
        this.channel?.postMessage({
          kind: "state",
          state: this.currentState,
        });
      }
      return;
    }
    if (envelope.kind === "state") {
      this.currentState = envelope.state;
      this.callbacks.onStateChange(envelope.state);
      return;
    }
    this.advanceCursor(envelope.event);
    this.callbacks.onEvent(envelope.event);
  };

  start(): void {
    this.offline = !(typeof navigator === "undefined"
      ? true
      : navigator.onLine);

    if (typeof globalThis.addEventListener === "function") {
      globalThis.addEventListener("online", this.handleOnline);
      globalThis.addEventListener("offline", this.handleOffline);
      this.listeningConnectivity = true;
    }

    const channelName = `iris-sse-${this.sessionId}`;
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel(channelName);
      this.channel.addEventListener("message", this.handleChannelMessage);
      this.channel.postMessage({ kind: "hello" });
    }

    if (
      typeof navigator !== "undefined" &&
      typeof navigator.locks.request === "function"
    ) {
      void this.acquireLeaderLock();
    } else {
      void this.runLeaderLoop();
    }
  }

  stop(): void {
    this.abortController.abort();
    this.streamAbortController?.abort();
    this.streamAbortController = null;
    this.wakeWaiter?.("abort");
    this.wakeWaiter = null;
    if (
      this.listeningConnectivity &&
      typeof globalThis.removeEventListener === "function"
    ) {
      globalThis.removeEventListener("online", this.handleOnline);
      globalThis.removeEventListener("offline", this.handleOffline);
      this.listeningConnectivity = false;
    }
    if (this.channel !== null) {
      this.channel.close();
      this.channel = null;
    }
  }

  private async acquireLeaderLock(): Promise<void> {
    try {
      await navigator.locks.request(
        `iris-sse-lock-${this.sessionId}`,
        { signal: this.abortController.signal },
        async () => {
          await this.runLeaderLoop();
        },
      );
    } catch {
      // Aborted while waiting for leadership.
    }
  }

  private emitState(state: SseConnectionState): void {
    this.currentState = state;
    this.callbacks.onStateChange(state);
    this.channel?.postMessage({ kind: "state", state });
  }

  /**
   * Transient events carry the newest assigned number, which can be ahead of
   * the text delivered so far. Reconnecting from it would skip that text.
   */
  private advanceCursor(event: StreamEvent): void {
    if (!isTransientEvent(event)) {
      this.lastSeq = Math.max(this.lastSeq, event.seq);
    }
  }

  private emitEvent(event: StreamEvent): void {
    this.advanceCursor(event);
    this.callbacks.onEvent(event);
    this.channel?.postMessage({ kind: "event", event });
  }

  private isAborted(): boolean {
    return this.abortController.signal.aborted;
  }

  private async runLeaderLoop(): Promise<void> {
    this.isLeader = true;
    this.backoffMs = MIN_BACKOFF_MS;
    this.silentReconnect = false;
    this.rapidEofCount = 0;
    try {
      while (!this.isAborted()) {
        await this.runLeaderStep();
      }
    } finally {
      this.isLeader = false;
    }
  }

  private async runLeaderStep(): Promise<void> {
    if (this.offline) {
      await this.pauseWhileOffline();
      return;
    }
    if (!this.silentReconnect) {
      this.emitState(
        this.currentState === "reconnecting" ? "reconnecting" : "connecting",
      );
    }
    const openedAt = Date.now();
    try {
      await this.consumeStreamOnce();
      await this.handleCleanEof(openedAt);
    } catch {
      await this.handleStreamError();
    }
  }

  private async pauseWhileOffline(): Promise<void> {
    this.silentReconnect = false;
    this.emitState("reconnecting");
    await this.waitUntilOnline();
    if (!this.isAborted()) {
      this.backoffMs = MIN_BACKOFF_MS;
    }
  }

  private async handleCleanEof(openedAt: number): Promise<void> {
    if (this.isAborted()) return;
    if (this.offline) {
      this.silentReconnect = false;
      this.emitState("reconnecting");
      return;
    }
    // Clean EOF: reset backoff before reconnecting and keep state "open"
    // for an immediate silent reconnect instead of flashing "reconnecting".
    this.backoffMs = MIN_BACKOFF_MS;
    this.silentReconnect = true;
    if (Date.now() - openedAt >= RAPID_EOF_WINDOW_MS) {
      this.rapidEofCount = 0;
      return;
    }
    this.rapidEofCount += 1;
    if (this.rapidEofCount <= MAX_IMMEDIATE_RAPID_EOFS) return;
    const reason = await this.sleepWithWake(this.backoffMs);
    if (reason === "timeout") {
      this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    }
  }

  private async handleStreamError(): Promise<void> {
    if (this.isAborted()) return;
    this.rapidEofCount = 0;
    this.silentReconnect = false;
    this.emitState("reconnecting");
    if (this.offline) return;
    const reason = await this.sleepWithWake(this.backoffMs);
    if (reason === "timeout") {
      this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    }
  }

  private handleParsedFrame(data: string): void {
    try {
      const parsedJson: unknown = JSON.parse(data);
      const validated = StreamEventSchema.safeParse(parsedJson);
      if (validated.success) this.emitEvent(validated.data);
    } catch {
      // Ignore malformed keepalive frames.
    }
  }

  private async readStreamBody(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): Promise<void> {
    const parser = createParser({
      onEvent: (msg) => {
        this.handleParsedFrame(msg.data);
      },
    });
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    try {
      while (!signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) break;
        parser.feed(decoder.decode(chunk.value, { stream: true }));
      }
    } finally {
      reader.releaseLock();
    }
  }

  private async consumeStreamOnce(): Promise<void> {
    const attemptController = new AbortController();
    this.streamAbortController = attemptController;
    const forwardAbort = () => {
      attemptController.abort();
    };
    if (this.abortController.signal.aborted) {
      attemptController.abort();
    } else {
      this.abortController.signal.addEventListener("abort", forwardAbort, {
        once: true,
      });
    }

    try {
      const cursor = Math.max(this.lastSeq, this.getAfterSeq?.() ?? 0);
      this.lastSeq = cursor;
      const url = `/api/stream?sessionId=${encodeURIComponent(this.sessionId)}&afterSeq=${String(cursor)}`;
      const response = await fetch(url, {
        headers: {
          Accept: "text/event-stream",
          "Last-Event-ID": String(cursor),
        },
        signal: attemptController.signal,
      });
      if (!response.ok || response.body === null) {
        throw new Error(`SSE HTTP ${String(response.status)}`);
      }
      this.backoffMs = MIN_BACKOFF_MS;
      this.emitState("open");
      await this.readStreamBody(response.body, attemptController.signal);
    } finally {
      this.abortController.signal.removeEventListener("abort", forwardAbort);
      if (this.streamAbortController === attemptController) {
        this.streamAbortController = null;
      }
    }
  }

  private waitUntilOnline(): Promise<void> {
    if (!this.offline || this.isAborted()) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        this.abortController.signal.removeEventListener("abort", onAbort);
        if (this.wakeWaiter === onWake) this.wakeWaiter = null;
        resolve();
      };
      const onAbort = () => {
        finish();
      };
      const onWake = (reason: WakeReason) => {
        if (reason === "online" || reason === "abort") finish();
      };
      this.wakeWaiter = onWake;
      this.abortController.signal.addEventListener("abort", onAbort, {
        once: true,
      });
    });
  }

  private sleepWithWake(ms: number): Promise<WakeReason> {
    if (this.isAborted()) return Promise.resolve("abort");
    return new Promise((resolve) => {
      let settled = false;
      const finish = (reason: WakeReason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.abortController.signal.removeEventListener("abort", onAbort);
        if (this.wakeWaiter === onWake) this.wakeWaiter = null;
        resolve(reason);
      };
      const onAbort = () => {
        finish("abort");
      };
      const onWake = (reason: WakeReason) => {
        finish(reason);
      };
      const timer = setTimeout(() => {
        finish("timeout");
      }, ms);
      this.wakeWaiter = onWake;
      this.abortController.signal.addEventListener("abort", onAbort, {
        once: true,
      });
    });
  }
}
