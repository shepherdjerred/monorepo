import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import {
  PermissionSchema,
  PermissionTaskSchema,
  type ActionItem,
  type TaskChoice,
  type TaskItem,
} from "@shepherdjerred/iris-protocol/permissions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createRequestSocketApp } from "#src/vault/routes-sockets.ts";
import { VaultStore } from "#src/vault/store.ts";
import type { SyncItemInput } from "#src/vault/types.ts";

const RP_ID = "iris.example.com";
const ORIGIN = `https://${RP_ID}`;
const TOKEN = "synthetic-broker-token";
const CREDENTIAL_ID = Buffer.from("synthetic-passkey").toString("base64url");

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });

function sha256(value: string | Uint8Array): Buffer {
  return createHash("sha256").update(value).digest();
}

function cosePublicKey(): string {
  const jwk = keys.publicKey.export({ format: "jwk" });
  return Buffer.concat([
    Buffer.from("a5010203262001215820", "hex"),
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from("225820", "hex"),
    Buffer.from(jwk.y ?? "", "base64url"),
  ]).toString("base64url");
}

/** What a phone does after Face ID. */
function answerChallenge(challenge: string, origin = ORIGIN) {
  const clientData = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge, origin }),
  );
  const authenticatorData = Buffer.concat([
    sha256(RP_ID),
    Buffer.from([0b0000_0101]), // present and verified
    Buffer.alloc(4),
  ]);
  const signature = sign(
    "sha256",
    Buffer.concat([authenticatorData, sha256(clientData)]),
    keys.privateKey,
  );
  return {
    id: CREDENTIAL_ID,
    rawId: CREDENTIAL_ID,
    type: "public-key",
    clientExtensionResults: {},
    response: {
      clientDataJSON: clientData.toString("base64url"),
      authenticatorData: authenticatorData.toString("base64url"),
      signature: signature.toString("base64url"),
    },
  };
}

function action(command: string, overrides: Partial<ActionItem> = {}) {
  return {
    type: "action",
    kind: "mc_command",
    scopeKey: "mc:moderation",
    scopeLabel: "TSMC moderation",
    label: command,
    fingerprint: sha256(command).toString("hex"),
    onceOnly: false,
    details: {},
    ...overrides,
  } satisfies ActionItem;
}

const OptionsSchema = z.object({
  challengeId: z.string(),
  options: z.object({ challenge: z.string() }),
});

const ITEMS: SyncItemInput[] = [
  {
    id: "login-shop",
    kind: "login",
    title: "Shop",
    domains: ["shop.example.net"],
    hint: "je***@example.com",
    tags: [],
    opUpdatedAt: "2026-12-26T00:00:00.000Z",
    payload: {
      kind: "login",
      username: "jerred@example.com",
      password: "synthetic",
      urls: ["https://shop.example.net/login"],
    },
  },
  {
    id: "card-1",
    kind: "card",
    title: "Test card",
    domains: [],
    hint: "Visa •••• 4242",
    tags: [],
    opUpdatedAt: "2026-12-26T00:00:00.000Z",
    payload: {
      kind: "card",
      cardholder: "Test Person",
      number: "4242424242424242",
      cvv: "123",
      expMonth: "12",
      expYear: "2030",
    },
  },
];

describe("vault task approvals", () => {
  let store: VaultStore;
  let app: ReturnType<typeof createRequestSocketApp>;

  beforeEach(async () => {
    store = await VaultStore.open(":memory:", randomBytes(32));
    store.savePasskey({
      id: CREDENTIAL_ID,
      label: "Phone",
      publicKeyB64: cosePublicKey(),
      counter: 0,
      transports: ["internal"],
      deviceType: "multiDevice",
      backedUp: true,
      aaguid: "",
    });
    store.upsertSyncedItems(ITEMS);
    app = createRequestSocketApp({
      store,
      brokerToken: TOKEN,
      publicBaseUrl: `${ORIGIN}:8445`,
      webauthn: {
        rpID: RP_ID,
        rpName: "Test",
        expectedOrigin: [ORIGIN, `${ORIGIN}:8443`],
        operatorLogin: "operator@example.com",
      },
    });
  });
  afterEach(() => {
    store.close();
  });

  async function call(path: string, body?: unknown) {
    const res = await app.request(`/v1${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "x-iris-broker-token": TOKEN,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data: unknown = await res.json();
    return { status: res.status, data };
  }

  async function createTask(items: readonly TaskItem[], chatId = "chat-a") {
    const { data } = await call("/tasks", { chatId, title: "A task", items });
    return z.object({ task: PermissionTaskSchema }).parse(data).task;
  }

  async function approve(
    taskId: string,
    choice: TaskChoice,
    tamper: {
      readonly choice?: TaskChoice;
      readonly origin?: string;
    } = {},
  ) {
    const started = await call(`/tasks/${taskId}/options`, choice);
    if (started.status !== 200) return started.status;
    const { challengeId, options } = OptionsSchema.parse(started.data);
    const { status } = await call(`/tasks/${taskId}/verify`, {
      choice: tamper.choice ?? choice,
      challengeId,
      response: answerChallenge(options.challenge, tamper.origin),
    });
    return status;
  }

  async function use(item: ActionItem, chatId = "chat-a") {
    const { data } = await call("/permissions/use", {
      chatId,
      scopeKey: item.scopeKey,
      fingerprint: item.fingerprint,
      onceOnly: item.onceOnly,
    });
    return (
      z.object({ permission: PermissionSchema.nullable() }).parse(data)
        .permission !== null
    );
  }

  it("approves a list once, for exactly those actions and one use each", async () => {
    const [first, second] = [action("ban one"), action("ban two")];
    const task = await createTask([first, second]);
    expect(await use(first)).toBe(false);
    expect(await approve(task.id, { duration: "once", fills: {} })).toBe(200);

    expect(await use(action("ban three"))).toBe(false);
    expect(await use(first, "chat-b")).toBe(false);
    expect([await use(first), await use(first)]).toEqual([true, false]);
    expect(await use(second)).toBe(true);
  });

  it.each([
    ["chat", { here: true, elsewhere: false }],
    ["all_30d", { here: true, elsewhere: true }],
    ["always", { here: true, elsewhere: true }],
  ] as const)(
    "%s covers the same kind of action, and only that kind",
    async (duration, expected) => {
      const task = await createTask([action("ban one")]);
      await approve(task.id, { duration, fills: {} });
      expect({
        here: await use(action("ban two")),
        elsewhere: await use(action("ban two"), "chat-b"),
      }).toEqual(expected);
      expect(await use(action("say hi", { scopeKey: "mc:other" }))).toBe(false);

      const [permission] = store.permissions.listPermissions();
      expect(permission?.expiresAt === null).toBe(duration === "always");
      expect(permission?.lastUsedAt).not.toBeNull();
      await call(`/permissions/${permission?.id ?? ""}/revoke`, {});
      expect(await use(action("ban two"))).toBe(false);
    },
  );

  it("never lets a longer approval cover a drastic action", async () => {
    const stop = action("stop", { onceOnly: true });
    const task = await createTask([stop, action("ban one")]);
    await approve(task.id, { duration: "always", fills: {} });
    expect([await use(stop), await use(stop)]).toEqual([true, false]);
    expect(await use(action("ban two"))).toBe(true);

    const alone = await createTask([stop]);
    expect(alone.durations).toEqual(["once"]);
  });

  it("refuses a choice changed after signing, another site, and a reused signature", async () => {
    const task = await createTask([action("ban one")]);
    const once: TaskChoice = { duration: "once", fills: {} };
    expect(
      await approve(task.id, once, {
        choice: { duration: "always", fills: {} },
      }),
    ).toBe(403);
    expect(
      await approve(task.id, once, { origin: "https://other.example.com" }),
    ).not.toBe(200);
    expect(store.permissions.getTask(task.id)?.status).toBe("pending");
    expect(await approve(task.id, once)).toBe(200);
    expect(await approve(task.id, once)).toBe(409);
  });

  it("covers a login and one card use with one approval", async () => {
    const site = "https://shop.example.net/cart";
    const task = await createTask([
      { type: "fill", kind: "login", site, includeIdentity: false },
      { type: "fill", kind: "card", site, includeIdentity: false },
    ]);
    expect(await approve(task.id, { duration: "chat", fills: {} })).toBe(400);
    expect(
      await approve(task.id, {
        duration: "chat",
        fills: {
          "0": { itemId: "login-shop", identityItemId: null },
          "1": { itemId: "card-1", identityItemId: null },
        },
      }),
    ).toBe(200);

    const fill = async (kind: "login" | "card", chatSessionId = "chat-a") => {
      const { data } = await call("/requests", {
        sessionId: `browser-${chatSessionId}`,
        chatSessionId,
        tabId: crypto.randomUUID(),
        kind,
        topUrl: site,
        reason: "Buy cat litter",
      });
      return z.object({ status: z.string() }).parse(data).status;
    };
    expect(await fill("login", "chat-b")).toBe("pending");
    expect([await fill("login"), await fill("login")]).toEqual([
      "approved",
      "approved",
    ]);
    expect([await fill("card"), await fill("card")]).toEqual([
      "approved",
      "pending",
    ]);
  });

  it("wakes the waiting command when a task is denied", async () => {
    const task = await createTask([action("ban one")]);
    const waiting = call(`/tasks/${task.id}/wait?timeoutMs=5000`);
    await call(`/tasks/${task.id}/deny`, {});
    const { data } = await waiting;
    expect(
      z.object({ task: PermissionTaskSchema }).parse(data).task.status,
    ).toBe("denied");
    expect(await use(action("ban one"))).toBe(false);
  });
});
