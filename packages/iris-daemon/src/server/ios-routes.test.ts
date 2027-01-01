import { readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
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
  const broker = new ApprovalBroker({ config, store });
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
  return { ctx, app, share, push, close };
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

describe("Iris iOS push routes", () => {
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
      expect(await push("unregister", target)).toMatchObject({ status: 200 });
      expect(await push("unregister", target)).toMatchObject({ status: 200 });
      expect(await push("test", target)).toMatchObject({ status: 404 });
      expect(ctx.store.ios.devices()).toHaveLength(1);
    } finally {
      await close();
    }
  });
});
