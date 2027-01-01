import { describe, expect, test } from "vitest";
import { z } from "zod";
import { handleChatMetaBrokerRequest } from "#src/node/chat-meta/chat-meta-handler.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-chat-meta-test-");

describe("handleChatMetaBrokerRequest", () => {
  test("creates, tags, lists, reads, searches, and sends across chats", async () => {
    const irisHome = await makeTempDir();
    const { config, store } = await createFixtureStore(irisHome);
    const startedRuns: string[] = [];

    const createRes = await handleChatMetaBrokerRequest(
      {
        config,
        store,
        callerSessionId: "home",
        asJson: true,
        startChatTurn: (input) => {
          startedRuns.push(input.session.id);
          return Promise.resolve({
            streamId: "stream-1",
            messageId: "msg-reply-1",
          });
        },
      },
      {
        op: "create",
        title: "Finance Review",
        message: "Audit recurring bills for Q1",
        tag: "Finance",
        run: true,
      },
    );
    expect(createRes.ok).toBe(true);
    const created = z
      .object({ sessionId: z.string(), streamId: z.string().nullable() })
      .parse(JSON.parse(createRes.stdout ?? "{}"));
    expect(created.sessionId).toMatch(/^topic-/u);
    expect(created.streamId).toBe("stream-1");
    expect(startedRuns).toEqual([created.sessionId]);

    const listRes = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: "home", asJson: true },
      { op: "list", tag: "Finance", includeArchived: false, limit: 20 },
    );
    expect(listRes.ok).toBe(true);
    const listed = z
      .object({
        count: z.number(),
        chats: z.array(z.object({ id: z.string(), tags: z.array(z.string()) })),
      })
      .parse(JSON.parse(listRes.stdout ?? "{}"));
    expect(listed.count).toBe(1);
    expect(listed.chats[0]?.id).toBe(created.sessionId);
    expect(listed.chats[0]?.tags).toEqual(["Finance"]);

    const searchRes = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: "home", asJson: true },
      {
        op: "search",
        query: "recurring bills",
        includeArchived: false,
        limit: 10,
      },
    );
    expect(searchRes.ok).toBe(true);
    expect(searchRes.stdout).toContain(created.sessionId);

    const readRes = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: "home", asJson: true },
      { op: "read", targetSessionId: created.sessionId, tail: 10 },
    );
    expect(readRes.ok).toBe(true);
    expect(readRes.stdout).toContain("Audit recurring bills for Q1");

    const selfSend = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: created.sessionId, asJson: true },
      {
        op: "send",
        targetSessionId: created.sessionId,
        message: "loop",
        run: false,
      },
    );
    expect(selfSend.ok).toBe(false);
    expect(selfSend.error).toContain("current chat itself");

    const tagRes = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: "home", asJson: true },
      {
        op: "tag",
        targetSessionId: created.sessionId,
        add: ["Priority"],
        remove: ["Finance"],
      },
    );
    expect(tagRes.ok).toBe(true);
    const tagged = z
      .object({ tags: z.array(z.string()) })
      .parse(JSON.parse(tagRes.stdout ?? "{}"));
    expect(tagged.tags).toEqual(["Priority"]);
  });

  test("refuses send with run:true and never starts a turn in an existing chat", async () => {
    const irisHome = await makeTempDir();
    const { config, store } = await createFixtureStore(irisHome);
    const target = await store.createTopic({
      title: "Privileged Chat",
      modelId: config.defaultDeepModel,
      modelTier: "deep",
      ephemeral: false,
    });
    const startedRuns: string[] = [];
    const startChatTurn = (input: {
      readonly session: { readonly id: string };
    }) => {
      startedRuns.push(input.session.id);
      return Promise.resolve({ streamId: "s-1", messageId: "m-1" });
    };

    const blocked = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: "home", asJson: true, startChatTurn },
      {
        op: "send",
        targetSessionId: target.id,
        message: "run this",
        run: true,
      },
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("cannot start a turn");
    expect(startedRuns).toEqual([]);

    const delivered = await handleChatMetaBrokerRequest(
      { config, store, callerSessionId: "home", asJson: true, startChatTurn },
      { op: "send", targetSessionId: target.id, message: "fyi", run: false },
    );
    expect(delivered.ok).toBe(true);
    expect(startedRuns).toEqual([]);
  });

  test("refuses autonomous heartbeat create, send, and tag while allowing list", async () => {
    const irisHome = await makeTempDir();
    const { config, store } = await createFixtureStore(irisHome);
    const target = await store.createTopic({
      title: "Existing Chat",
      modelId: config.defaultDeepModel,
      modelTier: "deep",
      ephemeral: false,
    });
    const startedRuns: string[] = [];
    const ctx = {
      config,
      store,
      callerSessionId: "home",
      isAutonomous: true,
      asJson: true,
      startChatTurn: (input: { readonly session: { readonly id: string } }) => {
        startedRuns.push(input.session.id);
        return Promise.resolve({ streamId: "s-1", messageId: "m-1" });
      },
    };

    const createRes = await handleChatMetaBrokerRequest(ctx, {
      op: "create",
      title: "Unauthorized",
      message: "hi",
      run: true,
    });
    expect(createRes.ok).toBe(false);
    expect(createRes.error).toContain("heartbeat");

    const sendRes = await handleChatMetaBrokerRequest(ctx, {
      op: "send",
      targetSessionId: target.id,
      message: "hi",
      run: false,
    });
    expect(sendRes.ok).toBe(false);
    expect(sendRes.error).toContain("heartbeat");

    const tagRes = await handleChatMetaBrokerRequest(ctx, {
      op: "tag",
      targetSessionId: target.id,
      add: ["Urgent"],
      remove: [],
    });
    expect(tagRes.ok).toBe(false);
    expect(tagRes.error).toContain("heartbeat");
    expect(startedRuns).toEqual([]);

    const listRes = await handleChatMetaBrokerRequest(ctx, {
      op: "list",
      includeArchived: false,
      limit: 10,
    });
    expect(listRes.ok).toBe(true);
  });
});
