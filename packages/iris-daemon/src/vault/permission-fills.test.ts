import { randomBytes } from "node:crypto";
import type { PermissionDuration } from "@shepherdjerred/iris-protocol/permissions";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { createRequestSocketApp } from "#src/vault/routes-sockets.ts";
import { VaultStore } from "#src/vault/store.ts";

const DOMAIN = "example.net";
const TOKEN = "synthetic-broker-token";
const ReplySchema = z.object({
  status: z.string().optional(),
  leaseId: z.string().optional(),
});

let store: VaultStore;
let app: ReturnType<typeof createRequestSocketApp>;

beforeEach(async () => {
  store = await VaultStore.open(":memory:", randomBytes(32));
  store.upsertSyncedItems(
    ["home", "work"].map((name) => ({
      id: name,
      kind: "login" as const,
      title: name,
      domains: [DOMAIN],
      hint: name,
      tags: [],
      opUpdatedAt: "2026-12-26T00:00:00.000Z",
      payload: {
        kind: "login" as const,
        username: `${name}@example.com`,
        password: "synthetic",
        urls: [`https://${DOMAIN}/login`],
      },
    })),
  );
  app = createRequestSocketApp({
    store,
    brokerToken: TOKEN,
    publicBaseUrl: "https://iris.example.com:8445",
    webauthn: {
      rpID: "iris.example.com",
      rpName: "Test",
      expectedOrigin: ["https://iris.example.com"],
      operatorLogin: "operator@example.com",
    },
  });
});
afterEach(() => {
  store.close();
});

function allow(itemId: string, duration: PermissionDuration) {
  const task = store.permissions.createTask({
    chatId: "chat-a",
    title: "Sign in",
    items: [
      {
        type: "fill",
        kind: "login",
        site: `https://${DOMAIN}/login`,
        domain: DOMAIN,
        includeIdentity: false,
      },
    ],
  });
  store.permissions.approveTask(task.id, {
    duration,
    fills: { "0": { itemId, identityItemId: null } },
  });
}

/** Which login a page gets, or the status when it gets none. */
async function fill(tabId: string, site = DOMAIN) {
  const res = await app.request("/v1/requests", {
    method: "POST",
    headers: {
      "x-iris-broker-token": TOKEN,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sessionId: "browser-a",
      chatSessionId: "chat-a",
      tabId,
      kind: "login",
      topUrl: `https://${site}/login`,
      reason: "Sign in",
    }),
  });
  const reply = ReplySchema.parse(await res.json());
  return reply.leaseId === undefined
    ? (reply.status ?? res.status)
    : store.getLease(reply.leaseId)?.itemId;
}

it("uses the login picked last, then goes back to the lasting one", async () => {
  allow("home", "chat");
  allow("work", "once");
  expect([await fill("1"), await fill("2")]).toEqual(["work", "home"]);
  allow("work", "chat");
  expect(await fill("3")).toBe("work");
});

it("keeps an approval for once when the fill fails", async () => {
  for (const tab of ["1", "2", "3"]) {
    expect(await fill(tab, "other.example.org")).toBe("pending");
  }
  allow("home", "once");
  expect(await fill("4")).toBe(429);
  for (const request of store.listPendingRequests()) {
    store.denyRequest(request.id);
  }
  expect([await fill("4"), await fill("5")]).toEqual(["home", "pending"]);
});
