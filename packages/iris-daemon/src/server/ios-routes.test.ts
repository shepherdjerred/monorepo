import { readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { createTestVault } from "#src/node/gates/gate.test-support.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-ios-");
const operator = "operator@example.com";
const headers = { "Tailscale-User-Login": operator };

async function server(irisHome: string) {
  const { config, store } = await createFixtureStore(irisHome);
  const runner = new FreeHandGatewayRunner({
    config,
    store,
    target: new LocalJobsSeatbeltTarget(config),
  });
  const vault = await createTestVault(irisHome);
  const broker = new ApprovalBroker({
    config,
    store,
    permissionVault: vault.client,
  });
  const ctx = {
    runner,
    broker,
    store,
    config: { ...config, operatorLogins: [operator] },
  };
  const app = createIrisApp(ctx);
  const share = (input: {
    shareId?: string;
    destination?: string;
    text?: string;
    files?: File[];
    steerStreamId?: string;
  }) => {
    const form = new FormData();
    form.set("shareId", input.shareId ?? crypto.randomUUID());
    form.set("destination", input.destination ?? "home");
    form.set("text", input.text ?? "Check this");
    if (input.steerStreamId !== undefined)
      form.set("steerStreamId", input.steerStreamId);
    for (const file of input.files ?? []) form.append("files", file);
    return app.request("/api/ios/share", {
      method: "POST",
      body: form,
      headers,
    });
  };
  const push = (action: string, payload: unknown) =>
    app.request(`/api/ios/push/${action}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  async function close() {
    // Wait for the real fixture turns, including the final metadata write.
    for (const session of store.listSessions()) {
      await vi.waitFor(async () => {
        const active = await runner.withTurnStart(session.id, () =>
          Promise.resolve(runner.getActiveStreamId(session.id)),
        );
        expect(active).toBeNull();
      });
    }
    store.close();
  }
  return { ctx, app, share, push, vault, close };
}

describe("Iris iOS share", () => {
  test("requires an allowed Tailscale identity outside fixtures and rejects browser posts", async () => {
    const { app, ctx, close } = await server(await makeTempHome());
    try {
      const route = "/api/ios/destinations";
      expect(await app.request(route)).toMatchObject({ status: 403 });
      const other = await app.request(route, {
        headers: { "Tailscale-User-Login": "other@example.com" },
      });
      expect(other.status).toBe(403);
      const browser = await app.request("/api/ios/share", {
        method: "POST",
        headers: { ...headers, Origin: "null" },
      });
      expect(browser.status).toBe(403);
      const config = { ...ctx.config, operatorLogins: [] };
      const unconfigured = createIrisApp({
        ...ctx,
        config: { ...config, fixtureMode: false },
      });
      expect(await unconfigured.request(route, { headers })).toMatchObject({
        status: 403,
      });
      const exposed = createIrisApp({
        ...ctx,
        config: { ...ctx.config, host: "0.0.0.0" },
      });
      expect(await exposed.request(route, { headers })).toMatchObject({
        status: 403,
      });
      const fixture = createIrisApp({ ...ctx, config });
      expect(await fixture.request(route)).toMatchObject({ status: 200 });
      expect(
        await fixture.request("/api/ios/push/register", { method: "POST" }),
      ).toMatchObject({ status: 403 });
    } finally {
      await close();
    }
  });

  test("rejects stale destinations and invalid content before creating topics", async () => {
    const { app, share, ctx, close } = await server(await makeTempHome());
    try {
      const archived = await ctx.store.createTopic({
        title: "Hidden",
        modelId: ctx.config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });
      await ctx.store.saveSessionMeta({
        ...archived,
        archivedAt: new Date().toISOString(),
      });
      const response = await app.request("/api/ios/destinations", { headers });
      expect(await response.json()).toEqual({
        sessions: [{ id: "home", title: "Iris", activeStreamId: null }],
      });
      expect(await share({ destination: archived.id })).toMatchObject({
        status: 404,
      });
      expect(await share({ destination: "missing" })).toMatchObject({
        status: 404,
      });
      expect(await share({ destination: "new", text: " " })).toMatchObject({
        status: 400,
      });
      expect(
        await share({
          destination: "new",
          files: [new File(["x"], "unsafe.html")],
        }),
      ).toMatchObject({ status: 415 });
      expect(
        await share({
          destination: "new",
          files: [new File([], "blank.pdf")],
        }),
      ).toMatchObject({ status: 413 });
      expect(await share({ shareId: "invalid" })).toMatchObject({
        status: 400,
      });
      expect(await share({ steerStreamId: "old" })).toMatchObject({
        status: 409,
      });
      expect(ctx.store.listSessions()).toHaveLength(2);
    } finally {
      await close();
    }
  });

  test("commits multipart shares once across concurrent retries and restart", async () => {
    const home = await makeTempHome();
    const { share, ctx, close } = await server(home);
    const input = {
      shareId: crypto.randomUUID(),
      destination: "new",
      text: "Read these",
      files: [new File(["hello"], "notes.txt"), new File(["pdf"], "test.pdf")],
    };
    let id: string;
    try {
      const [first, retry] = await Promise.all([share(input), share(input)]);
      expect(first.status).toBe(200);
      expect(retry.status).toBe(200);
      const topic = ctx.store
        .listSessions()
        .find((session) => session.kind === "topic");
      if (topic === undefined) throw new Error("Expected new topic");
      id = topic.id;
      expect(ctx.store.listSessions()).toHaveLength(2);
      expect(await first.json()).toEqual({ sessionId: id });
      expect(await retry.json()).toEqual({ sessionId: id });
      const state = await ctx.store.loadSessionState(id);
      expect(
        state.messages.filter((message) => message.role === "user"),
      ).toMatchObject([
        {
          source: "ios",
          clientTempId: input.shareId,
          parts: [
            { type: "text", text: input.text },
            {
              type: "file",
              name: "notes.txt",
              sizeBytes: 5,
              mediaType: "text/plain",
            },
            {
              type: "file",
              name: "test.pdf",
              sizeBytes: 3,
              mediaType: "application/pdf",
            },
          ],
        },
      ]);
      expect(
        await share({ ...input, files: [new File(["changed"], "notes.txt")] }),
      ).toMatchObject({ status: 409 });
    } finally {
      await close();
    }
    const restarted = await server(home);
    try {
      const response = await restarted.share(input);
      expect(await response.json()).toEqual({ sessionId: id });
      expect(restarted.ctx.store.listSessions()).toHaveLength(2);
    } finally {
      await restarted.close();
    }
  });

  test("racing shares never supersede a web send and only steer the selected stream", async () => {
    const { share, ctx, close } = await server(await makeTempHome());
    try {
      const caller = createIrisRouter().createCaller(ctx);
      const [web, native] = await Promise.all([
        caller.sessions.sendMessage({
          sessionId: "home",
          text: "First",
          clientTempId: "web-1",
        }),
        share({ text: "Second" }),
      ]);
      expect(native.status).toBe(409);
      expect(ctx.runner.getActiveStreamId("home")).toBe(web.streamId);
      const shareId = crypto.randomUUID();
      const stale = await share({ shareId, steerStreamId: "wrong" });
      expect(stale.status).toBe(409);
      expect(ctx.runner.getQueuedSteers("home")).toHaveLength(0);
      const request = { shareId, steerStreamId: web.streamId };
      const [steer, retry] = await Promise.all([
        share(request),
        share(request),
      ]);
      expect(steer.status).toBe(200);
      expect(retry.status).toBe(200);
      expect(ctx.runner.getQueuedSteers("home")).toEqual([
        { id: shareId, text: "Check this" },
      ]);
    } finally {
      await close();
    }
  });
});

describe("Iris share races", () => {
  test("a web run starting during upload wins and the staged file is removed", async () => {
    const { ctx, share, close } = await server(await makeTempHome());
    try {
      const write = ctx.store.writeAttachment.bind(ctx.store);
      const caller = createIrisRouter().createCaller(ctx);
      let webStreamId = "";
      vi.spyOn(ctx.store, "writeAttachment").mockImplementationOnce(
        async (...args) => {
          const result = await write(...args);
          const web = await caller.sessions.sendMessage({
            sessionId: "home",
            text: "Run first",
            clientTempId: "web-1",
          });
          webStreamId = web.streamId;
          return result;
        },
      );
      const response = await share({
        files: [new File(["image"], "image.heic")],
      });
      expect(response.status).toBe(409);
      expect(webStreamId).not.toBe("");
      expect(ctx.runner.getActiveStreamId("home")).toBe(webStreamId);
      const dir = path.join(ctx.store.getSessionDir("home"), "attachments");
      expect(await readdir(dir)).toEqual([]);
      const state = await ctx.store.loadSessionState("home");
      expect(
        state.messages.filter((message) => message.role === "user"),
      ).toMatchObject([{ clientTempId: "web-1" }]);
    } finally {
      await close();
    }
  });

  test.each(["before-turn", "after-turn"])(
    "recovers a share interrupted %s without duplicating either message",
    async (stage) => {
      const home = await makeTempHome();
      const { ctx, share, close } = await server(home);
      const input = { shareId: crypto.randomUUID(), text: "Only once" };
      try {
        if (stage === "before-turn") {
          const append = ctx.store.appendEvent.bind(ctx.store);
          vi.spyOn(ctx.store, "appendEvent").mockImplementationOnce(
            async (event) => {
              await append(event);
              throw new Error("Interrupted between user and assistant");
            },
          );
        } else {
          vi.spyOn(ctx.store.ios, "acceptShare").mockImplementationOnce(() => {
            throw new Error("Receipt unavailable");
          });
        }
        expect(await share(input)).toMatchObject({ status: 500 });
      } finally {
        await close();
      }
      const restarted = await server(home);
      try {
        expect(await restarted.share(input)).toMatchObject({ status: 200 });
        const state = await restarted.ctx.store.loadSessionState("home");
        expect(
          state.messages.filter((message) => message.role === "user"),
        ).toHaveLength(1);
        expect(
          state.messages.filter((message) => message.role === "assistant"),
        ).toHaveLength(1);
        expect(restarted.ctx.store.ios.getShare(input.shareId)?.accepted).toBe(
          1,
        );
      } finally {
        await restarted.close();
      }
    },
  );
});

describe("Iris iOS request status and approval routes", () => {
  test("returns only the completed assistant reply belonging to the accepted request", async () => {
    const { ctx, app, close } = await server(await makeTempHome());
    const timestamp = new Date().toISOString();
    const shareId = crypto.randomUUID();
    try {
      ctx.store.ios.reserveShare(shareId, "fixture-digest", "home");
      ctx.store.ios.acceptShare(shareId);
      for (const [id, role, parentMessageId, value] of [
        ["msg-user", "user", null, "Was the test backup successful?"],
        ["msg-answer", "assistant", "msg-user", "The test backup passed."],
        ["msg-other", "assistant", "msg-unrelated", "Unrelated answer."],
      ] as const) {
        const seq = ctx.store.nextSeq("home");
        await ctx.store.appendEvent({
          type: "message_created",
          seq,
          eventId: `event-${id}`,
          sessionId: "home",
          timestamp,
          message: {
            id,
            sessionId: "home",
            role,
            source: role === "user" ? "ios" : "web",
            parentMessageId,
            status: "complete",
            localKey: id,
            seq,
            createdAt: timestamp,
            updatedAt: timestamp,
            ...(role === "user" ? { clientTempId: shareId } : {}),
            parts: [{ type: "text", partId: id, text: value, state: "done" }],
          },
        });
      }
      const url = `/api/ios/requests/${shareId}`;
      const unauthorized = await app.request(url);
      expect(unauthorized.status).toBe(403);
      const response = await app.request(url, { headers });
      expect(await response.json()).toEqual({
        sessionId: "home",
        status: "done",
        answer: "The test backup passed.",
        updatedAt: timestamp,
      });
      const missing = await app.request(
        `/api/ios/requests/${crypto.randomUUID()}`,
        { headers },
      );
      expect(missing.status).toBe(404);
    } finally {
      await close();
    }
  });

  test("resolves a stable opaque reference and identifies an already reviewed approval", async () => {
    const { ctx, app, vault, close } = await server(await makeTempHome());
    try {
      const approval = await vault.client.createTask({
        chatId: "home",
        title: "Update the example document",
        items: [
          {
            type: "action",
            kind: "obsidian_write",
            label: "Update the example document",
            scopeKey: "demo",
            scopeLabel: "the example document",
            fingerprint: "a".repeat(64),
            onceOnly: false,
            details: {},
          },
        ],
      });
      const ref = ctx.store.ios.approvalRef("home", approval.id);
      expect(ref).not.toBe(approval.id);
      expect(ctx.store.ios.approvalRef("home", approval.id)).toBe(ref);
      const url = `/api/ios/approvals/${ref}`;
      const crossOrigin = await app.request(url, {
        headers: { ...headers, Origin: "null" },
      });
      expect(crossOrigin.status).toBe(403);
      const pending = await app.request(url, { headers });
      expect(await pending.json()).toEqual({
        sessionId: "home",
        approvalId: approval.id,
      });
      vault.deny(approval);
      const reviewed = await app.request(url, { headers });
      expect(await reviewed.json()).toEqual({
        sessionId: "home",
        approvalId: null,
      });
    } finally {
      await close();
    }
  });
});

describe("Iris iOS push routes", () => {
  test("rejects malformed multipart and JSON as client errors", async () => {
    const { app, close } = await server(await makeTempHome());
    try {
      const malformedForm = await app.request("/api/ios/share", {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "multipart/form-data; boundary=fixture",
        },
        body: "missing multipart framing",
      });
      expect(malformedForm.status).toBe(400);
      const malformedJson = await app.request("/api/ios/push/register", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: "missing JSON framing",
      });
      expect(malformedJson.status).toBe(400);
    } finally {
      await close();
    }
  });

  test("registers a Live Activity for the exact run and catches up a finished run", async () => {
    const { ctx, push, share, close } = await server(await makeTempHome());
    try {
      expect(await share({ text: "Check the example status" })).toMatchObject({
        status: 200,
      });
      await vi.waitFor(() => {
        expect(ctx.runner.getActiveRunInfo("home")).toBeNull();
      });
      const { messages } = await ctx.store.loadSessionState("home");
      const assistant = messages.findLast(
        (message) => message.role === "assistant",
      );
      if (assistant === undefined)
        throw new Error("Fixture assistant reply missing");
      const installationId = crypto.randomUUID();
      const registration = {
        installationId,
        activityId: "activity-fixture",
        sessionId: "home",
        messageId: assistant.id,
        token: "ab".repeat(32),
        environment: "sandbox",
      };
      vi.spyOn(ctx.store.apns, "configured").mockResolvedValue(true);
      const update = vi
        .spyOn(ctx.store.apns, "updateActivity")
        .mockResolvedValue(true);
      expect(
        await push("activity/register", {
          ...registration,
          messageId: "missing",
        }),
      ).toMatchObject({
        status: 404,
      });
      expect(await push("activity/register", registration)).toMatchObject({
        status: 200,
      });
      expect(update).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(registration),
        { status: "done", updatedAt: expect.any(String) },
      );
      expect(
        await push("activity/unregister", {
          installationId,
          activityId: "stale",
        }),
      ).toMatchObject({
        status: 200,
      });
      expect(ctx.store.ios.activities()).toHaveLength(1);
      expect(await push("activity/unregister", registration)).toMatchObject({
        status: 200,
      });
      expect(ctx.store.ios.activities()).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("validates credentials and tokens, rotates, tests only the target and unregisters", async () => {
    const { ctx, push, close } = await server(await makeTempHome());
    const target = { installationId: crypto.randomUUID() };
    const device = {
      ...target,
      token: "AB".repeat(32),
      environment: "production",
    };
    try {
      expect(
        await push("register", { ...device, token: "bad/token" }),
      ).toMatchObject({ status: 400 });
      expect(
        await push("register", { ...device, environment: "unknown" }),
      ).toMatchObject({ status: 400 });
      expect(await push("register", device)).toMatchObject({ status: 503 });
      expect(ctx.store.ios.devices()).toHaveLength(0);
      vi.spyOn(ctx.store.apns, "configured").mockResolvedValue(true);
      const send = vi.spyOn(ctx.store.apns, "send").mockResolvedValue(true);
      expect(await push("register", device)).toMatchObject({ status: 200 });
      expect(
        await push("register", { ...device, token: "CD".repeat(32) }),
      ).toMatchObject({ status: 200 });
      expect(
        await push("register", {
          ...device,
          installationId: crypto.randomUUID(),
        }),
      ).toMatchObject({ status: 200 });
      expect(ctx.store.ios.devices()).toHaveLength(2);
      expect(await push("test", target)).toMatchObject({ status: 200 });
      expect(send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ...target, token: "cd".repeat(32) }),
        { kind: "test", sessionId: "home" },
      );
      send.mockResolvedValue(false);
      expect(await push("test", target)).toMatchObject({ status: 502 });
      send.mockRejectedValueOnce(new Error("Internal provider details"));
      const unavailable = await push("test", target);
      expect(unavailable.status).toBe(502);
      expect(await unavailable.json()).toEqual({
        error: "Apple did not accept the notification.",
      });
      expect(await push("unregister", target)).toMatchObject({ status: 200 });
      expect(await push("unregister", target)).toMatchObject({ status: 200 });
      expect(await push("test", target)).toMatchObject({ status: 404 });
      expect(ctx.store.ios.devices()).toHaveLength(1);
    } finally {
      await close();
    }
  });
});
