import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamRepair } from "#src/sync/repair/stream-repair.ts";
import { SessionSseLeader } from "#src/sync/sse-leader.ts";
import {
  SessionStreamStore,
  type HydrateInput,
} from "#src/sync/stream-store.ts";

const TIMESTAMP = "2026-12-27T22:21:54.000Z";
const WORDS = ["The ", "quick ", "brown ", "fox ", "jumps ", "over ", "it."];
const SENTENCE = WORDS.join("");

const base = (seq: number) => ({
  seq,
  eventId: `e${String(seq)}`,
  sessionId: "topic-1",
  streamId: "run-1",
  timestamp: TIMESTAMP,
});

const LOG: readonly StreamEvent[] = [
  {
    ...base(1),
    type: "message_created",
    message: {
      id: "a1",
      localKey: "a1",
      sessionId: "topic-1",
      parentMessageId: null,
      role: "assistant",
      source: "web",
      status: "streaming",
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      seq: 1,
      parts: [],
    },
  },
  { ...base(2), type: "run_started", messageId: "a1", modelId: "test-model" },
  ...WORDS.map((delta, index): StreamEvent => ({
    ...base(index + 3),
    type: "text_delta",
    messageId: "a1",
    partId: "text-0",
    delta,
    done: false,
  })),
  { ...base(10), type: "run_completed", messageId: "a1" },
];

function serverAt(seq: number): HydrateInput {
  let state = createInitialSessionStreamState();
  for (const event of LOG.slice(0, seq)) state = applyStreamEvent(state, event);
  return state;
}

function shownText(messages: readonly IrisMessage[]): string {
  return messages
    .flatMap((message) => message.parts)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

function setup(fetchSnapshot: () => Promise<HydrateInput>) {
  const store = new SessionStreamStore("topic-1");
  const report = vi.fn();
  const repair = new StreamRepair({ store, fetchSnapshot, report });
  const push = (from: number, to: number) => {
    for (const event of LOG.slice(from - 1, to)) store.pushStreamEvent(event);
  };
  const text = () => shownText(store.getSnapshot().stream.messages);
  return { store, report, repair, push, text };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("StreamRepair", () => {
  it("restores words skipped between the first load and the live stream", async () => {
    const { store, report, push, text } = setup(() =>
      Promise.resolve(serverAt(8)),
    );
    store.hydrate(serverAt(4));
    push(7, 10);
    expect(text()).toBe("The quick ");
    await vi.waitFor(() => {
      expect(text()).toBe(SENTENCE);
    });
    expect(store.getSnapshot().stream.activeStreamId).toBeNull();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "gap", localSeq: 4, serverSeq: 8 }),
    );
  });

  it("holds events until the server can be reached again", async () => {
    vi.useFakeTimers();
    const fetchSnapshot = vi
      .fn<() => Promise<HydrateInput>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(serverAt(10));
    const { store, push, text } = setup(fetchSnapshot);
    store.hydrate(serverAt(4));
    push(7, 10);
    await vi.advanceTimersByTimeAsync(499);
    expect(text()).toBe("The quick ");
    await vi.advanceTimersByTimeAsync(1);
    expect(text()).toBe(SENTENCE);
  });

  it("continues when a missing number was never saved", async () => {
    const { store, push, text } = setup(() =>
      Promise.resolve({ ...serverAt(4), highestSeq: 7 }),
    );
    store.hydrate(serverAt(4));
    push(8, 10);
    await vi.waitFor(() => {
      expect(store.hasGap()).toBe(false);
    });
    expect(text()).toBe("The quick over it.");
  });

  it("replaces and reports a finished reply that differs from the server", async () => {
    const { store, report, repair, text } = setup(() =>
      Promise.resolve(serverAt(10)),
    );
    store.hydrate({
      ...serverAt(10),
      messages: serverAt(5).messages,
    });
    expect(text()).toBe("The quick brown ");
    await repair.verifyFinishedReply();
    expect(text()).toBe(SENTENCE);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "mismatch", changedMessages: 1 }),
    );
  });

  it("does not report a finished reply that matches", async () => {
    const { report, repair, push } = setup(() => Promise.resolve(serverAt(10)));
    push(1, 10);
    await repair.verifyFinishedReply();
    expect(report).not.toHaveBeenCalled();
  });
});

describe("SessionSseLeader cursor", () => {
  it("reconnects from delivered text, not from a queued steer's number", async () => {
    const steer: StreamEvent = {
      ...base(9),
      type: "steer_queued",
      steerId: "s1",
      text: "Shorter, please",
      transient: true,
    };
    const urls: string[] = [];
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("navigator", { onLine: true, locks: {} });
    const store = new SessionStreamStore("topic-1");
    const leader = new SessionSseLeader({
      sessionId: "topic-1",
      afterSeq: 0,
      getAfterSeq: () => store.getSnapshot().stream.highestSeq,
      callbacks: {
        onEvent: (event) => {
          store.pushStreamEvent(event);
        },
        onStateChange: () => {
          // Connection state is not part of this check.
        },
      },
    });
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(url);
      if (urls.length === 2) leader.stop();
      const frames = [...LOG.slice(0, 5), steer].map(
        (event) => `data: ${JSON.stringify(event)}\n\n`,
      );
      return Promise.resolve(new Response(frames.join("")));
    });
    leader.start();
    await vi.waitFor(() => {
      expect(urls).toHaveLength(2);
    });
    expect(urls[1]).toContain("afterSeq=5");
  });
});
