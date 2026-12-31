import { describe, expect, it, vi } from "vitest";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-state-load-");

describe("loadSessionState", () => {
  it("keeps text saved while a load is reading the log", async () => {
    const { store } = await createFixtureStore(await makeTempHome());
    const timestamp = "2026-12-27T22:21:54.000Z";
    const append = (delta: string) => {
      const seq = store.nextSeq("home");
      return store.appendEvent({
        seq,
        eventId: `e${String(seq)}`,
        sessionId: "home",
        timestamp,
        type: "text_delta",
        messageId: "a1",
        partId: "text-0",
        delta,
        done: false,
      });
    };
    const seq = store.nextSeq("home");
    await store.appendEvent({
      seq,
      eventId: "created",
      sessionId: "home",
      timestamp,
      type: "message_created",
      message: {
        id: "a1",
        localKey: "a1",
        sessionId: "home",
        parentMessageId: null,
        role: "assistant",
        source: "web",
        status: "streaming",
        createdAt: timestamp,
        updatedAt: timestamp,
        seq,
        parts: [],
      },
    });
    await append("The quick ");
    await store.rebuildIndex(); // Empties the cache, as a daemon restart does.

    // Finish reading the log, then save another event before the load ends.
    const readEvents = store.readEventsAfter.bind(store);
    vi.spyOn(store, "readEventsAfter").mockImplementationOnce(
      async (sessionId, afterSeq) => {
        const saved = await readEvents(sessionId, afterSeq);
        await append("brown fox");
        return saved;
      },
    );
    await Promise.all([
      store.loadSessionState("home"),
      store.loadSessionState("home"),
    ]);
    const { messages } = await store.loadSessionState("home");
    const part = messages[0]?.parts[0];
    expect(part?.type === "text" ? part.text : "").toBe("The quick brown fox");
    store.close();
  });
});
