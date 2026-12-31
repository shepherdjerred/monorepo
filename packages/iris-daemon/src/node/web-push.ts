import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type {
  IrisMessage,
  MessagePart,
} from "@shepherdjerred/iris-protocol/messages";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ApnsClient } from "#src/node/apns.ts";
import {
  buildInteractivePushPayload,
  DEFAULT_PUBLIC_ORIGIN,
  formatPushReplySnippet,
  PUSH_SNIPPET_MAX_LEN,
  serializeDeclarativeWebPushPayload,
  type WebPushPayload,
} from "#src/node/declarative-push.ts";
import type {
  PushSqliteStore,
  PushSubscriptionRecord,
} from "#src/store/push-store.ts";

const VAPID_SUBJECT = "mailto:iris@sjer.red";
const VAPID_EXPIRY_SECONDS = 12 * 3600;
const RECORD_SIZE = 4096;
const LONG_RUN_THRESHOLD_MS = 15_000;
const PUSH_TIMEOUT_MS = 10_000;

const ErrCodeSchema = z.object({ code: z.string() });
const VapidPrivateJwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(1),
  y: z.string().min(1),
  d: z.string().min(1),
});
const VapidKeyBundleSchema = z.object({
  publicKey: z.string().min(1),
  privateJwk: VapidPrivateJwkSchema,
  subject: z.string().min(1),
});

export type VapidKeyBundle = z.infer<typeof VapidKeyBundleSchema>;
export type PushFetch = (input: string, init: RequestInit) => Promise<Response>;

export type WebPushBroadcastResult = {
  readonly sent: number;
  readonly failed: number;
  readonly pruned: number;
};

export type BroadcastWebPushOptions = {
  readonly secretsDir: string;
  readonly pushStore: PushSqliteStore;
  readonly payload: WebPushPayload;
  readonly publicOrigin?: string;
  readonly fetchImpl?: PushFetch;
};

export type DispatchPushForEventOptions = {
  readonly apns?: ApnsClient;
  readonly config: Pick<IrisDaemonConfig, "fixtureMode" | "secretsDir"> & {
    readonly irisPublicUrl?: string;
  };
  readonly pushStore: PushSqliteStore;
  readonly getSession: (sessionId: string) => SessionMeta | null;
  readonly getLastAssistantSnippet?: (sessionId: string) => string | null;
  readonly countPendingBadge: () => number;
  readonly event: StreamEvent;
  readonly fetchImpl?: PushFetch;
};

function hkdfSha256(
  ikm: Buffer,
  salt: Buffer,
  info: Buffer | string,
  len: number,
): Buffer {
  const buf = typeof info === "string" ? Buffer.from(info) : info;
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, buf, len));
}

function toBase64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function generateVapidKeyBundle(): VapidKeyBundle {
  const { privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const privateJwk = VapidPrivateJwkSchema.parse(
    privateKey.export({ format: "jwk" }),
  );
  const x = Buffer.from(privateJwk.x, "base64url");
  const y = Buffer.from(privateJwk.y, "base64url");
  if (x.length !== 32 || y.length !== 32) {
    throw new Error("Generated VAPID P-256 coordinates must be 32 bytes");
  }
  const publicKey = Buffer.concat([Buffer.from([0x04]), x, y]).toString(
    "base64url",
  );
  return { publicKey, privateJwk, subject: VAPID_SUBJECT };
}

export async function loadOrCreateVapidKeys(
  secretsDir: string,
): Promise<VapidKeyBundle> {
  const vapidPath = path.join(secretsDir, "vapid.json");
  try {
    return VapidKeyBundleSchema.parse(
      JSON.parse(await fs.readFile(vapidPath, "utf8")),
    );
  } catch (error) {
    if (ErrCodeSchema.safeParse(error).data?.code !== "ENOENT") throw error;
  }

  await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
  const bundle = generateVapidKeyBundle();
  const tmp = path.join(secretsDir, `.vapid.${crypto.randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, `${JSON.stringify(bundle, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, vapidPath);
  } catch (error) {
    try {
      await fs.rm(tmp, { force: true });
    } catch {
      // Surface the original write error.
    }
    throw error;
  }
  return bundle;
}

export function buildVapidAuthHeader(
  endpoint: string,
  keys: VapidKeyBundle,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const header = toBase64UrlJson({ typ: "JWT", alg: "ES256" });
  const payload = toBase64UrlJson({
    aud: new URL(endpoint).origin,
    exp: nowSec + VAPID_EXPIRY_SECONDS,
    sub: keys.subject,
  });
  const unsigned = `${header}.${payload}`;
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: "jwk" });
  const sig = crypto
    .sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `vapid t=${unsigned}.${sig}, k=${keys.publicKey}`;
}

export function encryptWebPushPayload(
  plaintext: string,
  p256dhB64Url: string,
  authB64Url: string,
): Buffer {
  const uaPub = Buffer.from(p256dhB64Url, "base64url");
  if (uaPub.length !== 65 || uaPub[0] !== 0x04) {
    throw new Error("Invalid p256dh key: expected 65-byte uncompressed P-256");
  }
  const auth = Buffer.from(authB64Url, "base64url");
  if (auth.length !== 16) {
    throw new Error("Invalid auth secret: expected 16 bytes");
  }

  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPub);
  const salt = crypto.randomBytes(16);

  const info = Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]);
  const ikm = hkdfSha256(shared, auth, info, 32);
  const cek = hkdfSha256(ikm, salt, "Content-Encoding: aes128gcm\0", 16);
  const nonce = hkdfSha256(ikm, salt, "Content-Encoding: nonce\0", 12);

  const padded = Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])]);
  if (padded.length > RECORD_SIZE - 16) {
    throw new Error("Web Push payload exceeds single aes128gcm record limit");
  }
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(RECORD_SIZE, 0);

  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ct, tag]);
}

type DeliveryOutcome = "sent" | "pruned" | "failed";
type SendContext = {
  readonly serialized: string;
  readonly urgency: "high" | "normal";
  readonly keys: VapidKeyBundle;
  readonly pushStore: PushSqliteStore;
  readonly fetchImpl: PushFetch;
};

async function deliverSinglePush(
  sub: PushSubscriptionRecord,
  ctx: SendContext,
): Promise<DeliveryOutcome> {
  const body = encryptWebPushPayload(ctx.serialized, sub.p256dh, sub.auth);
  const res = await ctx.fetchImpl(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: buildVapidAuthHeader(sub.endpoint, ctx.keys),
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: "3600",
      Urgency: ctx.urgency,
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
  if (res.status === 404 || res.status === 410) {
    ctx.pushStore.remove(sub.endpoint);
    return "pruned";
  }
  if (res.ok) {
    ctx.pushStore.markSuccess(sub.endpoint, new Date().toISOString());
    return "sent";
  }
  return "failed";
}

export async function broadcastWebPush(
  options: BroadcastWebPushOptions,
): Promise<WebPushBroadcastResult> {
  const subs = options.pushStore.list();
  if (subs.length === 0) return { sent: 0, failed: 0, pruned: 0 };

  const { payload } = options;
  const sendCtx: SendContext = {
    serialized: serializeDeclarativeWebPushPayload(
      payload,
      options.publicOrigin ?? DEFAULT_PUBLIC_ORIGIN,
    ),
    urgency: payload.urgency ?? "normal",
    keys: await loadOrCreateVapidKeys(options.secretsDir),
    pushStore: options.pushStore,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
  };

  const outcomes = await Promise.allSettled(
    subs.map((sub) => deliverSinglePush(sub, sendCtx)),
  );
  const counts = { sent: 0, failed: 0, pruned: 0 };
  for (const outcome of outcomes) {
    counts[outcome.status === "fulfilled" ? outcome.value : "failed"] += 1;
  }
  return counts;
}

function sessionUrl(sessionId: string): string {
  return sessionId === "home" ? "/" : `/c/${encodeURIComponent(sessionId)}`;
}

export function extractMessageText(parts: readonly MessagePart[]): string {
  return parts
    .filter((part) => part.type === "text")
    .map((part) => part.text.trim())
    .filter((text) => text !== "")
    .join("\n");
}

export function extractLastAssistantText(
  messages: readonly IrisMessage[],
): string | null {
  const msg = messages.findLast((item) => item.role === "assistant");
  if (msg === undefined) return null;
  const text = extractMessageText(msg.parts);
  return text === "" ? null : text;
}

function buildRunCompletedPayload(
  event: Extract<StreamEvent, { type: "run_completed" }>,
  getSession: (sessionId: string) => SessionMeta | null,
  getLastAssistantSnippet?: (sessionId: string) => string | null,
): WebPushPayload | null {
  const durationMs = event.metadata?.durationMs;
  if (durationMs === undefined || durationMs < LONG_RUN_THRESHOLD_MS) {
    return null;
  }
  const title = getSession(event.sessionId)?.title.trim();
  const rawSnippet = getLastAssistantSnippet?.(event.sessionId) ?? "";
  const snippet = formatPushReplySnippet(rawSnippet, PUSH_SNIPPET_MAX_LEN);
  return {
    title: title !== undefined && title !== "" ? title : "Iris",
    body: snippet === "" ? "Iris finished responding." : snippet,
    url: sessionUrl(event.sessionId),
    tag: `done:${event.sessionId}`,
    urgency: "normal",
  };
}

export function buildPushPayloadForEvent(
  event: StreamEvent,
  getSession: (sessionId: string) => SessionMeta | null,
  getLastAssistantSnippet?: (sessionId: string) => string | null,
): WebPushPayload | null {
  if (event.type === "approval_requested") {
    return {
      title: "Iris needs approval",
      body: event.summary,
      url: sessionUrl(event.sessionId),
      tag: `approval:${event.approvalId}`,
      urgency: "high",
    };
  }
  if (
    event.type === "message_created" &&
    event.message.source === "heartbeat" &&
    event.message.role === "assistant"
  ) {
    const body = formatPushReplySnippet(
      extractMessageText(event.message.parts),
      PUSH_SNIPPET_MAX_LEN,
    );
    if (body === "" || body.startsWith("All clear")) return null;
    return {
      title: "Iris Heartbeat",
      body,
      url: "/",
      tag: "iris-heartbeat",
      urgency: "high",
    };
  }
  if (event.type === "run_completed") {
    return buildRunCompletedPayload(event, getSession, getLastAssistantSnippet);
  }
  return buildInteractivePushPayload(event, sessionUrl);
}

async function dispatchPushSafe(opts: BroadcastWebPushOptions): Promise<void> {
  try {
    await broadcastWebPush(opts);
  } catch {
    // Push delivery is best-effort and must never throw into the event loop.
  }
}

export function maybeDispatchPushForEvent(
  options: DispatchPushForEventOptions,
): void {
  if (options.config.fixtureMode) return;
  const web = options.pushStore.list().length > 0;
  if (!web && options.apns?.hasDevices() !== true) return;
  const payload = buildPushPayloadForEvent(
    options.event,
    options.getSession,
    options.getLastAssistantSnippet,
  );
  if (payload === null) return;
  const badge = options.countPendingBadge();
  // Only the eligibility decision is shared. Never forward the web title,
  // summary, snippets or action identifiers to Apple's notification service.
  const kind = nativeAlertKind(options.event.type);
  if (kind !== null) {
    options.apns?.broadcast({
      kind,
      sessionId: options.event.sessionId,
      badge,
      ...(options.event.type === "approval_requested"
        ? { approvalId: options.event.approvalId }
        : {}),
    });
  }
  if (!web) return;
  void dispatchPushSafe({
    secretsDir: options.config.secretsDir,
    pushStore: options.pushStore,
    payload: { ...payload, badge },
    ...(options.config.irisPublicUrl === undefined
      ? {}
      : { publicOrigin: options.config.irisPublicUrl }),
    ...(options.fetchImpl === undefined
      ? {}
      : { fetchImpl: options.fetchImpl }),
  });
}

function nativeAlertKind(type: StreamEvent["type"]) {
  if (type === "approval_requested") return "approval" as const;
  if (type === "question_requested") return "question" as const;
  if (type === "plan_updated") return "plan" as const;
  if (type === "message_created") return "heartbeat" as const;
  if (type === "run_completed") return "done" as const;
  return null;
}
