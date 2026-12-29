import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearSessionStoreCache,
  getCachedSessionCount,
  getOrCreateSessionStreamStore,
  hasCachedSession,
  MAX_CACHED_SESSIONS,
  SessionStreamStore,
} from "#src/sync/stream-store.ts";

function makeMessage(input: {
  readonly id: string;
  readonly seq: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly sessionId?: string;
  readonly status?: "complete" | "streaming";
}): IrisMessage {
  const status = input.status ?? "complete";
  const now = "2026-12-27T22:21:54.000Z";
  return {
    id: input.id,
    localKey: input.id,
    sessionId: input.sessionId ?? "topic-1",
    parentMessageId: null,
    role: input.role,
    source: "web",
    status,
    createdAt: now,
    updatedAt: now,
    seq: input.seq,
    parts:
      input.text === ""
        ? []
        : [
            {
              type: "text",
              partId: "text-0",
              text: input.text,
              state: status === "streaming" ? "streaming" : "done",
            },
          ],
  };
}

describe("SessionStreamStore.hydrate", () => {
  it("never clobbers live streamed text when a stale sessions.get snapshot arrives mid-turn", () => {
    const store = new SessionStreamStore("topic-1");
    store.hydrate({
      messages: [makeMessage({ id: "u1", seq: 1, role: "user", text: "Hi" })],
      highestSeq: 1,
      activeStreamId: null,
    });

    const now = "2026-12-27T22:21:56.000Z";
    store.pushStreamEvent({
      seq: 2,
      eventId: "e2",
      sessionId: "topic-1",
      streamId: "run-1",
      timestamp: now,
      type: "message_created",
      message: makeMessage({
        id: "a1",
        seq: 2,
        role: "assistant",
        text: "",
        status: "streaming",
      }),
    });
    store.pushStreamEvent({
      seq: 3,
      eventId: "e3",
      sessionId: "topic-1",
      streamId: "run-1",
      timestamp: now,
      type: "run_started",
      messageId: "a1",
      modelId: "gpt-6.2-sol",
    });
    store.pushStreamEvent({
      seq: 4,
      eventId: "e4",
      sessionId: "topic-1",
      streamId: "run-1",
      timestamp: now,
      type: "text_delta",
      messageId: "a1",
      partId: "text-0",
      delta: "I picked a numbe",
      done: false,
    });

    // Stale refetch from seq=2 (empty assistant message) arrives after seq=4
    store.hydrate({
      messages: [
        makeMessage({ id: "u1", seq: 1, role: "user", text: "Hi" }),
        makeMessage({
          id: "a1",
          seq: 2,
          role: "assistant",
          text: "",
          status: "streaming",
        }),
      ],
      highestSeq: 2,
      activeStreamId: "run-1",
    });

    store.pushStreamEvent({
      seq: 5,
      eventId: "e5",
      sessionId: "topic-1",
      streamId: "run-1",
      timestamp: now,
      type: "text_delta",
      messageId: "a1",
      partId: "text-0",
      delta: "r and then treated it like a rule.",
      done: false,
    });
    store.pushStreamEvent({
      seq: 6,
      eventId: "e6",
      sessionId: "topic-1",
      streamId: "run-1",
      timestamp: now,
      type: "run_completed",
      messageId: "a1",
    });

    const assistant = store
      .getSnapshot()
      .stream.messages.find((m) => m.id === "a1");
    const textPart = assistant?.parts.find((p) => p.type === "text");
    expect(textPart?.type).toBe("text");
    if (textPart?.type === "text") {
      expect(textPart.text).toBe(
        "I picked a number and then treated it like a rule.",
      );
    }
  });
});

describe("session stream store LRU cache", () => {
  beforeEach(() => {
    clearSessionStoreCache();
  });

  afterEach(() => {
    clearSessionStoreCache();
  });

  it("evicts the least-recently-used idle session beyond MAX_CACHED_SESSIONS and resets state on re-entry", () => {
    const first = getOrCreateSessionStreamStore("s-0");
    first.hydrate({
      messages: [
        makeMessage({
          id: "u0",
          seq: 1,
          role: "user",
          text: "Cached message",
          sessionId: "s-0",
        }),
      ],
      highestSeq: 1,
      activeStreamId: null,
    });

    for (let i = 1; i < MAX_CACHED_SESSIONS; i += 1) {
      getOrCreateSessionStreamStore(`s-${String(i)}`);
    }
    expect(getCachedSessionCount()).toBe(MAX_CACHED_SESSIONS);
    expect(hasCachedSession("s-0")).toBe(true);

    // Adding one more idle session evicts s-0 (the oldest idle entry).
    getOrCreateSessionStreamStore("s-new");
    expect(getCachedSessionCount()).toBe(MAX_CACHED_SESSIONS);
    expect(hasCachedSession("s-0")).toBe(false);
    expect(hasCachedSession("s-1")).toBe(true);
    expect(hasCachedSession("s-new")).toBe(true);

    // Re-creating an evicted session returns a clean store with empty state.
    const recreated = getOrCreateSessionStreamStore("s-0");
    expect(recreated).not.toBe(first);
    expect(recreated.getSnapshot().stream.messages).toHaveLength(0);
    expect(recreated.getSnapshot().stream.highestSeq).toBe(0);
  });

  it("touches recency on cache access and hydrate so recently used sessions stay cached", () => {
    const s0 = getOrCreateSessionStreamStore("s-0");
    const s1 = getOrCreateSessionStreamStore("s-1");
    for (let i = 2; i < MAX_CACHED_SESSIONS; i += 1) {
      getOrCreateSessionStreamStore(`s-${String(i)}`);
    }

    // Touch s-0 via access and s-1 via hydrate; s-2 becomes the oldest idle entry.
    expect(getOrCreateSessionStreamStore("s-0")).toBe(s0);
    s1.hydrate({ messages: [], highestSeq: 0, activeStreamId: null });

    getOrCreateSessionStreamStore("s-overflow");
    expect(hasCachedSession("s-0")).toBe(true);
    expect(hasCachedSession("s-1")).toBe(true);
    expect(hasCachedSession("s-2")).toBe(false);
    expect(hasCachedSession("s-overflow")).toBe(true);
  });

  it("never evicts subscribed sessions even when they are oldest, and trims once unsubscribed", () => {
    const subscribedStore = getOrCreateSessionStreamStore("sub-0");
    const unsub0 = subscribedStore.subscribe(() => {
      // No-op listener for subscription pinning test.
    });

    for (let i = 1; i < MAX_CACHED_SESSIONS; i += 1) {
      getOrCreateSessionStreamStore(`idle-${String(i)}`);
    }

    // sub-0 is oldest but subscribed; idle-1 must be evicted instead.
    getOrCreateSessionStreamStore("idle-extra");
    expect(hasCachedSession("sub-0")).toBe(true);
    expect(hasCachedSession("idle-1")).toBe(false);
    expect(getCachedSessionCount()).toBe(MAX_CACHED_SESSIONS);

    // If every cached session is subscribed, size can temporarily exceed the cap.
    const unsubs: (() => void)[] = [unsub0];
    clearSessionStoreCache();
    for (let i = 0; i <= MAX_CACHED_SESSIONS; i += 1) {
      const store = getOrCreateSessionStreamStore(`pinned-${String(i)}`);
      unsubs.push(
        store.subscribe(() => {
          // No-op listener for subscription pinning test.
        }),
      );
    }
    expect(getCachedSessionCount()).toBe(MAX_CACHED_SESSIONS + 1);

    // Unsubscribing the oldest pinned session lets the cache trim back to the cap.
    unsubs[1]?.();
    expect(hasCachedSession("pinned-0")).toBe(false);
    expect(getCachedSessionCount()).toBe(MAX_CACHED_SESSIONS);

    for (const unsub of unsubs) unsub();
  });

  it("never evicts actively streaming sessions with zero subscribers until streaming completes", () => {
    const streaming = getOrCreateSessionStreamStore("stream-0");
    const now = "2026-12-27T22:21:56.000Z";
    streaming.pushStreamEvent({
      seq: 1,
      eventId: "e1",
      sessionId: "stream-0",
      streamId: "run-0",
      timestamp: now,
      type: "run_started",
      messageId: "a0",
      modelId: "gpt-6.2-sol",
    });
    expect(streaming.isIdle()).toBe(false);

    for (let i = 1; i < MAX_CACHED_SESSIONS; i += 1) {
      getOrCreateSessionStreamStore(`idle-${String(i)}`);
    }

    // stream-0 is oldest with 0 subscribers, but activeStreamId !== null protects it.
    getOrCreateSessionStreamStore("idle-extra");
    expect(hasCachedSession("stream-0")).toBe(true);
    expect(hasCachedSession("idle-1")).toBe(false);

    // Once the stream finishes, stream-0 becomes idle and can be evicted.
    streaming.pushStreamEvent({
      seq: 2,
      eventId: "e2",
      sessionId: "stream-0",
      streamId: "run-0",
      timestamp: now,
      type: "run_completed",
      messageId: "a0",
    });
    expect(streaming.isIdle()).toBe(true);

    getOrCreateSessionStreamStore("idle-extra-2");
    expect(hasCachedSession("stream-0")).toBe(false);
    expect(getCachedSessionCount()).toBe(MAX_CACHED_SESSIONS);
  });

  it("tracks lastRunError updates and clears cleanly on optimistic user message", () => {
    const store = getOrCreateSessionStreamStore("err-session");
    expect(store.getSnapshot().lastRunError).toBeNull();

    store.setLastRunError("Network timeout");
    expect(store.getSnapshot().lastRunError).toBe("Network timeout");

    store.addOptimisticUserMessage(
      makeMessage({
        id: "tmp-1",
        seq: 1,
        role: "user",
        text: "Retry",
        sessionId: "err-session",
      }),
    );
    expect(store.getSnapshot().lastRunError).toBeNull();
  });
});
