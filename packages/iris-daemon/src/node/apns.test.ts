import { generateKeyPairSync, verify } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http2";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import { describe, expect, test, vi } from "vitest";
import { ApnsClient, ApnsTransport, type ApnsPost } from "#src/node/apns.ts";
import { maybeDispatchPushForEvent } from "#src/node/web-push.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-apns-");

async function fixture(post: ApnsPost) {
  const { config, store } = await createFixtureStore(await makeTempHome());
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  await writeFile(
    path.join(config.secretsDir, "apns.json"),
    JSON.stringify({
      keyId: "ABCD123456",
      teamId: "EFGH123456",
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    }),
    { mode: 0o600 },
  );
  const apns = new ApnsClient(store.ios, config.secretsDir, post);
  await store.ios.register({
    installationId: crypto.randomUUID(),
    token: "ab".repeat(32),
    environment: "sandbox",
  });
  const device = store.ios.devices()[0];
  if (device === undefined) throw new Error("Missing test registration");
  return { publicKey, apns, store, device, config };
}

describe("native APNs delivery", () => {
  test("authenticates to the selected Apple endpoint with a reusable ES256 provider token", async () => {
    const post = vi.fn<ApnsPost>().mockResolvedValue({ status: 200 });
    const { apns, device, store, publicKey } = await fixture(post);
    try {
      const alert = { kind: "test", sessionId: "home" } as const;
      await Promise.all([
        apns.send(device, alert),
        apns.send({ ...device, environment: "production" }, alert),
      ]);
      const [first, second] = post.mock.calls;
      if (first === undefined || second === undefined)
        throw new Error("Expected both Apple environments");
      expect(first[0]).toBe("https://api.sandbox.push.apple.com");
      expect(second[0]).toBe("https://api.push.apple.com");
      expect(first[1]).toMatchObject({
        ":method": "POST",
        ":path": `/3/device/${device.token}`,
        "apns-topic": "red.sjer.iris",
        "apns-push-type": "alert",
      });
      const authorization = first[1]["authorization"];
      expect(second[1]["authorization"]).toBe(authorization);
      const [header, claims, signature] =
        authorization?.replace(/^bearer /u, "").split(".") ?? [];
      if (
        header === undefined ||
        claims === undefined ||
        signature === undefined
      )
        throw new Error("Expected signed provider JWT");
      expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
        alg: "ES256",
        kid: "ABCD123456",
      });
      expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
        iss: "EFGH123456",
        iat: expect.any(Number),
      });
      expect(
        verify(
          "sha256",
          Buffer.from(`${header}.${claims}`),
          { key: publicKey, dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64url"),
        ),
      ).toBe(true);
    } finally {
      store.close();
    }
  });

  test("sends all five native kinds without Web Push subscriptions or private content", async () => {
    const post = vi.fn<ApnsPost>().mockResolvedValue({ status: 200 });
    const { apns, store, config } = await fixture(post);
    const timestamp = new Date().toISOString();
    const base = { sessionId: "home", timestamp, eventId: "e", seq: 1 };
    const dispatch = (event: StreamEvent, fixtureMode = false) => {
      maybeDispatchPushForEvent({
        event,
        apns,
        config: { fixtureMode, secretsDir: config.secretsDir },
        pushStore: store.push,
        getSession: () => null,
        countPendingBadge: () => 3,
        getLastAssistantSnippet: () => "private reply",
      });
    };
    const heartbeat = (text: string): StreamEvent => ({
      ...base,
      type: "message_created",
      message: {
        id: "m",
        localKey: "m",
        sessionId: "home",
        parentMessageId: null,
        role: "assistant",
        source: "heartbeat",
        status: "complete",
        createdAt: timestamp,
        updatedAt: timestamp,
        seq: 1,
        parts: [{ type: "text", partId: "p", text, state: "done" }],
      },
    });
    try {
      dispatch(heartbeat("All clear"));
      dispatch(heartbeat("private fixture"), true);
      dispatch({
        ...base,
        type: "run_completed",
        messageId: "m",
        metadata: { durationMs: 1 },
      });
      dispatch(heartbeat("private update"));
      dispatch({
        ...base,
        type: "run_completed",
        messageId: "m",
        metadata: { durationMs: 15_000 },
      });
      dispatch({
        ...base,
        type: "approval_requested",
        approvalId: "private-id",
        kind: "send_email",
        summary: "private summary",
        scopeKey: "private scope",
        details: {},
      });
      dispatch({
        ...base,
        type: "question_requested",
        question: {
          id: "private-id",
          sessionId: "home",
          toolCallId: "private-call",
          createdAt: timestamp,
          questions: [
            {
              id: "q",
              question: "private question",
              multiSelect: false,
              allowOther: true,
              options: [
                { id: "a", label: "A", recommended: true },
                { id: "b", label: "B", recommended: false },
              ],
            },
          ],
        },
      });
      dispatch({
        ...base,
        type: "plan_updated",
        plan: {
          id: "p",
          title: "private plan",
          status: "awaiting_approval",
          updatedAt: timestamp,
          steps: [{ id: "step", title: "private step", status: "pending" }],
        },
      });
      await vi.waitFor(() => {
        expect(post).toHaveBeenCalledTimes(5);
      });
      const payloads = post.mock.calls.map((call) => {
        const payload = call[2];
        expect(payload).not.toContain("private");
        return JSON.parse(payload);
      });
      for (const kind of [
        "approval",
        "question",
        "plan",
        "heartbeat",
        "done",
      ]) {
        expect(payloads).toContainEqual({
          kind,
          sessionId: "home",
          aps: {
            alert: { title: "Iris", body: expect.any(String) },
            sound: "default",
            badge: 3,
            ...(kind === "approval" ? { category: "IRIS_APPROVAL" } : {}),
          },
          ...(kind === "approval" ? { approvalRef: expect.any(String) } : {}),
        });
      }
    } finally {
      store.close();
    }
  });
});

describe("APNs Live Activity delivery", () => {
  test("sends generic content, ends a completed run, and keeps newer token registrations", async () => {
    const post = vi.fn<ApnsPost>().mockResolvedValue({ status: 200 });
    const { apns, store } = await fixture(post);
    const activity = {
      installationId: crypto.randomUUID(),
      activityId: "activity-a",
      sessionId: "topic-asked",
      messageId: "msg-assistant",
      token: "12".repeat(32),
      environment: "sandbox",
      expiresAt: Date.now() + 60_000,
    } as const;
    const updatedAt = new Date().toISOString();
    try {
      const first = await store.ios.registerActivity(activity);
      let finishOld:
        | ((result: { status: number; reason: string }) => void)
        | undefined;
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      );
      const old = apns.updateActivity(first, { status: "running", updatedAt });
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
      store.ios.advanceActivities(
        activity.sessionId,
        activity.messageId,
        "msg-follow-up",
      );
      const rotated = await store.ios.registerActivity({
        ...activity,
        token: "23".repeat(32),
        expiresAt: activity.expiresAt + 2000,
      });
      expect(rotated.expiresAt).toBe(first.expiresAt);
      expect(rotated.messageId).toBe("msg-follow-up");
      finishOld?.({ status: 410, reason: "Unregistered" });
      expect(await old).toBe(false);
      expect(store.ios.activities()).toEqual([rotated]);
      expect(
        await apns.updateActivity(rotated, { status: "needsYou", updatedAt }),
      ).toBe(true);
      expect(post.mock.calls[1]?.[1]).toMatchObject({
        ":path": `/3/device/${rotated.token}`,
        "apns-topic": "red.sjer.iris.push-type.liveactivity",
        "apns-push-type": "liveactivity",
      });
      expect(JSON.parse(post.mock.calls[1]?.[2] ?? "")).toEqual({
        aps: {
          timestamp: expect.any(Number),
          event: "update",
          "content-state": { status: "needsYou", updatedAt },
        },
      });
      expect(
        await apns.updateActivity(rotated, { status: "done", updatedAt }),
      ).toBe(true);
      expect(JSON.parse(post.mock.calls[2]?.[2] ?? "")).toEqual({
        aps: {
          timestamp: expect.any(Number),
          event: "end",
          "content-state": { status: "done", updatedAt },
          "dismissal-date": expect.any(Number),
        },
      });
      expect(store.ios.activities()).toEqual([]);
    } finally {
      store.close();
    }
  });
});

describe("APNs responses", () => {
  test("keeps refreshed registrations after delayed rejection and only prunes invalid tokens", async () => {
    const post = vi
      .fn<ApnsPost>()
      .mockResolvedValueOnce({ status: 410, reason: "Unregistered" })
      .mockResolvedValueOnce({ status: 503, reason: "ServiceUnavailable" })
      .mockResolvedValueOnce({ status: 400, reason: "BadDeviceToken" });
    const { apns, store, device } = await fixture(post);
    try {
      await store.ios.register(device);
      const current = store.ios.devices()[0];
      if (current === undefined)
        throw new Error("Expected refreshed registration");
      const alert = { kind: "test", sessionId: "home" } as const;
      expect(await apns.send(device, alert)).toBe(false);
      expect(store.ios.devices()).toEqual([current]);
      expect(await apns.send(current, alert)).toBe(false);
      expect(store.ios.devices()).toEqual([current]);
      expect(await apns.send(current, alert)).toBe(false);
      expect(store.ios.devices()).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  test("reads both empty and JSON HTTP/2 responses over a reused connection", async () => {
    const server = createServer((request, response) => {
      const accepted = request.url === "/accept";
      response.writeHead(accepted ? 200 : 410);
      response.end(accepted ? "" : JSON.stringify({ reason: "Unregistered" }));
    });
    const transport = new ApnsTransport();
    let sessions = 0;
    server.on("session", () => {
      sessions += 1;
    });
    await new Promise<void>((resolve, reject) => {
      server.on("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("Expected test port");
      const origin = `http://127.0.0.1:${String(address.port)}`;
      const post = (target: string) =>
        transport.post(origin, { ":method": "POST", ":path": target }, "{}");
      expect(await post("/accept")).toEqual({ status: 200 });
      expect(await post("/reject")).toEqual({
        status: 410,
        reason: "Unregistered",
      });
      expect(sessions).toBe(1);
    } finally {
      transport.close();
      server.close();
    }
  });
});
