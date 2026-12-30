import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { SessionMetaSchema } from "@shepherdjerred/iris-protocol/sessions";
import { afterEach, describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { formatPushReplySnippet } from "#src/node/declarative-push.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import {
  broadcastWebPush,
  buildPushPayloadForEvent,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  extractLastAssistantText,
  loadOrCreateVapidKeys,
  maybeDispatchPushForEvent,
  type PushFetch,
} from "#src/node/web-push.ts";
import { createIrisApp } from "#src/server/app.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createPushRouter } from "#src/server/router-push.ts";
import { PushSqliteStore } from "#src/store/push-store.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const tempDirs: string[] = [];
const OK_FETCH: PushFetch = () =>
  Promise.resolve(new Response(null, { status: 201 }));
const NO_SESSION = () => null;

afterEach(async () => {
  const dirs = tempDirs.splice(0);
  await Promise.all(
    dirs.map((d) => fs.rm(d, { recursive: true, force: true })),
  );
});

async function mkTmp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mkSub() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const p256dh = ecdh.getPublicKey().toString("base64url");
  const auth = authSecret.toString("base64url");
  return { ecdh, authSecret, p256dh, auth };
}

function hkdf(ikm: Buffer, salt: Buffer, info: Buffer | string, len: number) {
  const buf = typeof info === "string" ? Buffer.from(info) : info;
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, buf, len));
}

function parseB64Json(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

function decryptAes128Gcm(ct: Buffer, sub: ReturnType<typeof mkSub>): string {
  const salt = ct.subarray(0, 16);
  expect([ct.readUInt32BE(16), ct[20]]).toEqual([4096, 65]);
  const asPub = ct.subarray(21, 86);
  expect(asPub[0]).toBe(0x04);
  const body = ct.subarray(86);
  const shared = sub.ecdh.computeSecret(asPub);
  const uaPub = sub.ecdh.getPublicKey();
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]);
  const ikm = hkdf(shared, sub.authSecret, info, 32);
  const cek = hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16);
  const nonce = hkdf(ikm, salt, "Content-Encoding: nonce\0", 12);
  const dec = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  dec.setAuthTag(body.subarray(-16));
  const plain = dec.update(body.subarray(0, -16));
  const padded = Buffer.concat([plain, dec.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) end -= 1;
  expect(padded[end]).toBe(0x02);
  return padded.subarray(0, end).toString("utf8");
}

function mkDb() {
  const db = new Database(":memory:");
  const pushStore = new PushSqliteStore(db);
  pushStore.initTables();
  return { db, pushStore };
}

function addSub(
  store: PushSqliteStore,
  endpoint: string,
  sub: ReturnType<typeof mkSub>,
  label: string,
) {
  store.upsert({ endpoint, p256dh: sub.p256dh, auth: sub.auth, label });
}

describe("VAPID keys & RFC 8292 JWT signing", () => {
  test("generates, persists with 0600 mode, and reloads identical keys", async () => {
    const dir = await mkTmp("iris-vapid-");
    const first = await loadOrCreateVapidKeys(dir);
    expect(await loadOrCreateVapidKeys(dir)).toEqual(first);
    expect(first.subject).toBe("mailto:iris@sjer.red");
    const pub = Buffer.from(first.publicKey, "base64url");
    expect([pub.length, pub[0]]).toEqual([65, 0x04]);
    const st = await fs.stat(path.join(dir, "vapid.json"));
    expect(st.mode & 0o777).toBe(0o600);
    expect(await fs.readdir(dir)).toEqual(["vapid.json"]);
  });

  test("builds RFC 8292 ES256 JWT verifiable against exported public key", async () => {
    const keys = await loadOrCreateVapidKeys(await mkTmp("iris-jwt-"));
    const now = 1_750_000_000;
    const hdr = buildVapidAuthHeader("https://web.push.apple.com/t", keys, now);
    const match = /^vapid t=([^,]+), k=(.+)$/u.exec(hdr);
    expect(match?.[2]).toBe(keys.publicKey);
    const [h = "", p = "", s = ""] = (match?.[1] ?? "").split(".");
    expect(parseB64Json(h)).toEqual({ typ: "JWT", alg: "ES256" });
    expect(parseB64Json(p)).toEqual({
      aud: "https://web.push.apple.com",
      exp: now + 12 * 3600,
      sub: "mailto:iris@sjer.red",
    });
    const raw = Buffer.from(keys.publicKey, "base64url");
    const key = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: raw.subarray(1, 33).toString("base64url"),
        y: raw.subarray(33, 65).toString("base64url"),
      },
      format: "jwk",
    });
    const sig = Buffer.from(s, "base64url");
    const opts = { key, dsaEncoding: "ieee-p1363" as const };
    expect(sig.length).toBe(64);
    expect(crypto.verify("sha256", Buffer.from(`${h}.${p}`), opts, sig)).toBe(
      true,
    );
  });
});

describe("RFC 8291 aes128gcm encryption", () => {
  test("round-trips JSON byte-for-byte and rejects malformed keys", () => {
    const sub = mkSub();
    const input = JSON.stringify({
      title: "Iris needs approval",
      body: "Send email — ☕ ready",
      url: "/c/topic-abc",
      tag: "approval:apr-1",
      badge: 3,
    });
    const ct = encryptWebPushPayload(input, sub.p256dh, sub.auth);
    expect(decryptAes128Gcm(ct, sub)).toBe(input);
    const badPub = Buffer.alloc(32).toString("base64url");
    const badAuth = Buffer.alloc(8).toString("base64url");
    expect(() => encryptWebPushPayload("x", badPub, sub.auth)).toThrow(
      /p256dh/u,
    );
    expect(() => encryptWebPushPayload("x", sub.p256dh, badAuth)).toThrow(
      /auth/u,
    );
  });
});

describe("broadcastWebPush & stream event triggers", () => {
  test("marks 201 successes, prunes 410 Gone, and counts 500 failures", async () => {
    const secretsDir = await mkTmp("iris-broadcast-");
    const { db, pushStore } = mkDb();
    try {
      const [okSub, goneSub, errSub] = [mkSub(), mkSub(), mkSub()];
      addSub(pushStore, "https://p.test/ok", okSub, "iPhone");
      addSub(pushStore, "https://p.test/gone", goneSub, "Old");
      addSub(pushStore, "https://p.test/err", errSub, "Mac");

      let wireJson = "";
      const fetchImpl: PushFetch = async (url, init) => {
        if (!url.endsWith("/ok")) {
          const status = url.endsWith("/gone") ? 410 : 500;
          return new Response(null, { status });
        }
        const h = new Headers(init.headers);
        expect(h.get("content-encoding")).toBe("aes128gcm");
        expect(h.get("content-type")).toBe("application/octet-stream");
        expect(h.get("ttl")).toBe("3600");
        expect(h.get("urgency")).toBe("high");
        expect(h.get("authorization")).toMatch(/^vapid t=.+, k=.+$/u);
        const raw =
          init.body instanceof Uint8Array ? init.body : new Uint8Array();
        wireJson = decryptAes128Gcm(Buffer.from(raw), okSub);
        return new Response(null, { status: 201 });
      };

      const wire = {
        title: "Alert",
        body: "Check",
        url: "/c/t1",
        tag: "a:1",
        badge: 2,
      };
      const payload = { ...wire, urgency: "high" as const };
      const res = await broadcastWebPush({
        secretsDir,
        pushStore,
        payload,
        fetchImpl,
      });
      expect(res).toEqual({ sent: 1, failed: 1, pruned: 1 });
      expect(JSON.parse(wireJson)).toEqual({
        web_push: 8030,
        notification: {
          title: "Alert",
          body: "Check",
          navigate: "https://jobs.tailnet-1a49.ts.net/c/t1",
          icon: "https://jobs.tailnet-1a49.ts.net/icon-192.png",
          tag: "a:1",
          app_badge: 2,
          mutable: false,
        },
        ...wire,
      });
      const left = pushStore.list();
      expect(left.map((r) => r.endpoint).sort()).toEqual([
        "https://p.test/err",
        "https://p.test/ok",
      ]);
      expect(
        left.find((r) => r.endpoint.endsWith("/ok"))?.lastSuccessAt,
      ).not.toBeNull();
      expect(
        left.find((r) => r.endpoint.endsWith("/err"))?.lastSuccessAt,
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  test("maps approval, heartbeat, and long run_completed events and skips fixtureMode", async () => {
    const secretsDir = await mkTmp("iris-events-");
    const { db, pushStore } = mkDb();
    try {
      addSub(pushStore, "https://p.test/live", mkSub(), "Phone");
      const now = new Date().toISOString();
      const baseEvt = { seq: 1, eventId: "e1", timestamp: now };
      const approvalEvt: StreamEvent = {
        ...baseEvt,
        sessionId: "topic-42",
        type: "approval_requested",
        approvalId: "apr-9",
        kind: "send_email",
        summary: "Send email",
        scopeKey: "email:team",
        details: {},
      };
      expect(buildPushPayloadForEvent(approvalEvt, NO_SESSION)).toEqual({
        title: "Iris needs approval",
        body: "Send email",
        url: "/c/topic-42",
        tag: "approval:apr-9",
        urgency: "high",
      });
      const mkHb = (text: string): StreamEvent => ({
        ...baseEvt,
        sessionId: "home",
        type: "message_created",
        message: {
          id: "m1",
          localKey: "m1",
          sessionId: "home",
          parentMessageId: null,
          role: "assistant",
          source: "heartbeat",
          status: "complete",
          createdAt: now,
          updatedAt: now,
          seq: 1,
          parts: [{ type: "text", partId: "p1", text, state: "done" }],
        },
      });
      expect(
        buildPushPayloadForEvent(mkHb("All clear"), NO_SESSION),
      ).toBeNull();
      expect(
        buildPushPayloadForEvent(mkHb("Flight delayed"), NO_SESSION),
      ).toEqual({
        title: "Iris Heartbeat",
        body: "Flight delayed",
        url: "/",
        tag: "iris-heartbeat",
        urgency: "high",
      });
      const mkRun = (durationMs: number): StreamEvent => ({
        ...baseEvt,
        sessionId: "home",
        type: "run_completed",
        messageId: "m2",
        metadata: { durationMs },
      });
      expect(buildPushPayloadForEvent(mkRun(4000), NO_SESSION)).toBeNull();
      expect(buildPushPayloadForEvent(mkRun(18_500), NO_SESSION)).toEqual({
        title: "Iris",
        body: "Iris finished responding.",
        url: "/",
        tag: "done:home",
        urgency: "normal",
      });

      let delivered = 0;
      await new Promise<void>((resolve) => {
        const fetchImpl: PushFetch = () => {
          delivered += 1;
          resolve();
          return Promise.resolve(new Response(null, { status: 201 }));
        };
        const base = {
          pushStore,
          getSession: NO_SESSION,
          countPendingBadge: () => 5,
          event: approvalEvt,
          fetchImpl,
        };
        maybeDispatchPushForEvent({
          ...base,
          config: { fixtureMode: true, secretsDir },
        });
        expect(delivered).toBe(0);
        maybeDispatchPushForEvent({
          ...base,
          config: { fixtureMode: false, secretsDir },
        });
      });
      expect(delivered).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe("router-push & /iris-sw.js headers", () => {
  test("status, subscribe, sendTest, unsubscribe, and SW headers work", async () => {
    const [irisHome, webDistDir] = await Promise.all([
      mkTmp("iris-rp-"),
      mkTmp("iris-wd-"),
    ]);
    const config = await loadDaemonConfig({
      irisHome,
      webDistDir,
      fixtureMode: true,
    });
    await ensureIrisDirectories(config);
    const store = new FileSqliteSessionStore(config);
    await store.initialize();
    const broker = new ApprovalBroker({ config, store });
    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const ctx = { config, store, runner, broker };
    try {
      const caller = irisTrpc.createCallerFactory(
        createPushRouter({ fetchImpl: OK_FETCH }),
      )(ctx);
      const initial = await caller.status();
      expect(Buffer.from(initial.publicKey, "base64url").length).toBe(65);
      expect(initial.subscriptions).toEqual([]);

      const sub = mkSub();
      const keys = { p256dh: sub.p256dh, auth: sub.auth };
      const ep = "https://web.push.apple.com/tok";
      await expect(
        caller.subscribe({ endpoint: "http://bad.test/p", keys, label: "Bad" }),
      ).rejects.toThrow(/HTTPS/u);
      expect(
        await caller.subscribe({ endpoint: ep, keys, label: "iPhone" }),
      ).toEqual({ ok: true });
      expect(await caller.sendTest()).toEqual({
        sent: 1,
        failed: 0,
        pruned: 0,
      });

      const afterSend = await caller.status();
      expect(afterSend.subscriptions[0]?.endpointHost).toBe(
        "web.push.apple.com",
      );
      expect(afterSend.subscriptions[0]?.lastSuccessAt).not.toBeNull();
      expect(await caller.unsubscribe({ endpoint: ep })).toEqual({ ok: true });
      const afterUnsub = await caller.status();
      expect(afterUnsub.subscriptions).toEqual([]);

      const app = createIrisApp(ctx);
      const missingSw = await app.request("http://localhost/iris-sw.js");
      expect(missingSw.status).toBe(404);
      await fs.writeFile(
        path.join(webDistDir, "iris-sw.js"),
        "self.addEventListener('push', () => {});\n",
      );
      const swRes = await app.request("http://localhost/iris-sw.js");
      expect(swRes.status).toBe(200);
      expect(swRes.headers.get("content-type")).toBe(
        "application/javascript; charset=utf-8",
      );
      expect(swRes.headers.get("service-worker-allowed")).toBe("/");
      expect(swRes.headers.get("cache-control")).toBe(
        "no-cache, no-store, must-revalidate",
      );
    } finally {
      store.close();
    }
  });
});

describe("formatPushReplySnippet", () => {
  test("strips markdown syntax, replaces code fences, and normalizes whitespace", () => {
    expect(formatPushReplySnippet("")).toBe("");
    expect(formatPushReplySnippet("   \n\t  ")).toBe("");
    expect(formatPushReplySnippet("###   \n\n![](https://x.test/a.png)")).toBe(
      "",
    );
    expect(
      formatPushReplySnippet(
        "## Summary\nCheck [the report](https://sjer.red/r) and ![chart](https://sjer.red/c.png).",
      ),
    ).toBe("Summary Check the report and chart.");
    expect(
      formatPushReplySnippet(
        "Ran:\n```ts\nconst x = 1;\nconsole.log(x);\n```\nDone.",
      ),
    ).toBe("Ran: [code] Done.");
    expect(
      formatPushReplySnippet(
        "**Bold**, __also bold__, *italic*, _also italic_, ~~old~~, `cmd`, snake_case_id, 2 * 3, #42",
      ),
    ).toBe(
      "Bold, also bold, italic, also italic, old, cmd, snake_case_id, 2 * 3, #42",
    );
  });

  test("truncates at word boundaries >= 60% of maxLen and trims trailing punctuation", () => {
    const exact = "a".repeat(160);
    expect(formatPushReplySnippet(exact, 160)).toBe(exact);

    const trimmed = formatPushReplySnippet(
      "Alpha beta, gamma delta epsilon",
      15,
    );
    expect(trimmed).toBe("Alpha beta…");
    expect(trimmed.length).toBeLessThanOrEqual(15);

    const cleanBoundary = formatPushReplySnippet("Alpha beta gamma delta", 17);
    expect(cleanBoundary).toBe("Alpha beta gamma…");
    expect(cleanBoundary.length).toBeLessThanOrEqual(17);

    const longToken = formatPushReplySnippet(
      "Go https://example.com/very/long/unbreakable/path/segment",
      24,
    );
    expect(longToken).toBe("Go https://example.com/…");
    expect(longToken.length).toBeLessThanOrEqual(24);
  });
});

describe("rich run_completed & heartbeat push payloads", () => {
  test("uses rich formatted snippet on long run_completed and falls back when empty", () => {
    const now = new Date().toISOString();
    const session = SessionMetaSchema.parse({
      id: "topic-7",
      kind: "topic",
      title: "Deploy check",
      slug: "2026-12-28-deploy-check-pic7",
      modelId: "claude-sonnet-4-6",
      modelTier: "deep",
      createdAt: now,
      updatedAt: now,
    });
    const runEvt: StreamEvent = {
      seq: 5,
      eventId: "e5",
      sessionId: "topic-7",
      timestamp: now,
      type: "run_completed",
      messageId: "m5",
      metadata: { durationMs: 22_000 },
    };
    const getSession = (id: string) => (id === "topic-7" ? session : null);

    expect(
      buildPushPayloadForEvent(
        runEvt,
        getSession,
        () =>
          "### Status\n**All pods healthy** after [rollout](https://argo.sjer.red):\n```sh\nkubectl get pods\n```",
      ),
    ).toEqual({
      title: "Deploy check",
      body: "Status All pods healthy after rollout: [code]",
      url: "/c/topic-7",
      tag: "done:topic-7",
      urgency: "normal",
    });

    expect(buildPushPayloadForEvent(runEvt, getSession, () => null)).toEqual({
      title: "Deploy check",
      body: "Iris finished responding.",
      url: "/c/topic-7",
      tag: "done:topic-7",
      urgency: "normal",
    });

    expect(buildPushPayloadForEvent(runEvt, getSession, () => "   ")).toEqual({
      title: "Deploy check",
      body: "Iris finished responding.",
      url: "/c/topic-7",
      tag: "done:topic-7",
      urgency: "normal",
    });

    const hbEvt: StreamEvent = {
      seq: 6,
      eventId: "e6",
      sessionId: "home",
      timestamp: now,
      type: "message_created",
      message: {
        id: "m6",
        localKey: "m6",
        sessionId: "home",
        parentMessageId: null,
        role: "assistant",
        source: "heartbeat",
        status: "complete",
        createdAt: now,
        updatedAt: now,
        seq: 6,
        parts: [
          {
            type: "text",
            partId: "p1",
            text: "## Alert\n**Flight** [DL402](https://delta.com) delayed 45m",
            state: "done",
          },
        ],
      },
    };
    expect(buildPushPayloadForEvent(hbEvt, NO_SESSION)).toEqual({
      title: "Iris Heartbeat",
      body: "Alert Flight DL402 delayed 45m",
      url: "/",
      tag: "iris-heartbeat",
      urgency: "high",
    });
  });
});

describe("extractLastAssistantText & declarative snippet dispatch", () => {
  test("extractLastAssistantText returns latest assistant text and maybeDispatchPushForEvent forwards snippet", async () => {
    const now = new Date().toISOString();
    const mkMsg = (
      id: string,
      role: IrisMessage["role"],
      parts: IrisMessage["parts"],
    ): IrisMessage => ({
      id,
      localKey: id,
      sessionId: "home",
      parentMessageId: null,
      role,
      source: "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts,
    });
    expect(extractLastAssistantText([])).toBeNull();
    expect(
      extractLastAssistantText([
        mkMsg("u1", "user", [
          { type: "text", partId: "p1", text: "Hi", state: "done" },
        ]),
      ]),
    ).toBeNull();
    expect(
      extractLastAssistantText([
        mkMsg("a1", "assistant", [
          { type: "text", partId: "p1", text: "Old reply", state: "done" },
        ]),
        mkMsg("a2", "assistant", [
          { type: "reasoning", partId: "p2", text: "Thinking", state: "done" },
          { type: "text", partId: "p3", text: "First line", state: "done" },
          { type: "text", partId: "p4", text: "Second line", state: "done" },
        ]),
        mkMsg("u2", "user", [
          { type: "text", partId: "p5", text: "Thanks", state: "done" },
        ]),
      ]),
    ).toBe("First line\nSecond line");
    expect(
      extractLastAssistantText([
        mkMsg("a1", "assistant", [
          { type: "text", partId: "p1", text: "Old reply", state: "done" },
        ]),
        mkMsg("a2", "assistant", [
          {
            type: "reasoning",
            partId: "p2",
            text: "Only thought",
            state: "done",
          },
        ]),
      ]),
    ).toBeNull();

    const secretsDir = await mkTmp("iris-snippet-dispatch-");
    const { db, pushStore } = mkDb();
    try {
      const sub = mkSub();
      addSub(pushStore, "https://p.test/phone", sub, "Phone");
      let decrypted = "";
      await new Promise<void>((resolve) => {
        const fetchImpl: PushFetch = (_url, init) => {
          const raw =
            init.body instanceof Uint8Array ? init.body : new Uint8Array();
          decrypted = decryptAes128Gcm(Buffer.from(raw), sub);
          resolve();
          return Promise.resolve(new Response(null, { status: 201 }));
        };
        maybeDispatchPushForEvent({
          config: {
            fixtureMode: false,
            secretsDir,
            irisPublicUrl: "https://iris.tailnet.ts.net:8443",
          },
          pushStore,
          getSession: NO_SESSION,
          getLastAssistantSnippet: () => "**Build green** — ready to merge.",
          countPendingBadge: () => 1,
          event: {
            seq: 2,
            eventId: "e2",
            sessionId: "home",
            timestamp: now,
            type: "run_completed",
            messageId: "a2",
            metadata: { durationMs: 19_000 },
          },
          fetchImpl,
        });
      });
      expect(JSON.parse(decrypted)).toEqual({
        web_push: 8030,
        notification: {
          title: "Iris",
          body: "Build green — ready to merge.",
          navigate: "https://iris.tailnet.ts.net:8443/",
          icon: "https://iris.tailnet.ts.net:8443/icon-192.png",
          tag: "done:home",
          app_badge: 1,
          mutable: false,
        },
        title: "Iris",
        body: "Build green — ready to merge.",
        url: "/",
        tag: "done:home",
        badge: 1,
      });
    } finally {
      db.close();
    }
  });
});
