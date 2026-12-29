import { expect, test, vi } from "vitest";
import { z } from "zod";
import { MediaAuth } from "#application/media-auth.ts";
import { CredentialCipher } from "#application/security.ts";
import { MediaError } from "#application/errors.ts";
import type { AuthStore, PlexAuthentication } from "#application/auth.ts";
import { createMediaApp } from "./app.ts";
import { actor, fixture, headers } from "./http.test-support.ts";
import { mediaRequestFailure } from "./validation.ts";

function unexpected(): never {
  throw new Error("private fixture detail");
}

async function setup() {
  const { dependencies } = fixture();
  let pending: Parameters<AuthStore["saveLogin"]>[0] | null = null;
  const commit = vi.fn(() => Promise.resolve(actor));
  const store: AuthStore = {
    async saveLogin(login) {
      pending = login;
    },
    getLogin: () => Promise.resolve(pending),
    completeLogin: commit,
    getSession: unexpected,
    revokeSession: unexpected,
    updateCredential: unexpected,
    updateAccess: unexpected,
  };
  const plex: PlexAuthentication = {
    createPin: () =>
      Promise.resolve({
        id: 12,
        code: "private-code",
        authorizationUrl: headers.Origin,
        deviceState: "private-device",
        expiresAt: new Date(Date.now() + 60_000),
      }),
    resolvePin: () =>
      Promise.resolve({
        accountId: actor.plexAccountId,
        displayName: actor.displayName,
        token: "private-account",
      }),
    resolveServerAccess: () =>
      Promise.resolve({
        accountId: actor.plexAccountId,
        serverMachineId: "fixture",
        serverToken: "private-server",
        permittedSectionIds: ["1"],
        permittedMediaKinds: ["movie"],
        plexRestricted: false,
      }),
    refresh: unexpected,
    resolveServerToken: unexpected,
  };
  const auth = new MediaAuth(
    store,
    plex,
    new CredentialCipher(Buffer.alloc(32).toString("base64")),
    {
      ownerAccountId: "owner",
      sessionLifetimeMs: 60_000,
    },
  );
  dependencies.auth = auth;
  const events: unknown[] = [];
  dependencies.onError = (error, id) => {
    events.push(mediaRequestFailure(error, id));
  };
  const app = createMediaApp(dependencies);
  const { id, browserToken } = await auth.start();
  const poll = () =>
    app.request("/api/v1/auth/plex/poll/" + id, {
      method: "POST",
      headers: {
        Origin: headers.Origin,
        Cookie: "__Host-media-login=" + browserToken,
      },
    });
  return { events, store, plex, commit, poll };
}

test.each([
  ["login_lookup", "unexpected"],
  ["resolve_pin", "schema"],
  ["library_access", "type_contract"],
  ["login_commit", "unexpected"],
] as const)(
  "an unexpected %s failure emits only the stage, class and request ID",
  async (stage, category) => {
    const { store, plex, commit, events, poll } = await setup();
    if (stage === "login_lookup") store.getLogin = unexpected;
    if (stage === "resolve_pin")
      plex.resolvePin = () => {
        z.number().parse("private detail");
        return unexpected();
      };
    if (stage === "library_access")
      plex.resolveServerAccess = () => {
        throw new TypeError("private detail");
      };
    if (stage === "login_commit") commit.mockImplementation(unexpected);
    const response = await poll();
    expect(response.status).toBe(500);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.text()).not.toContain("private");
    expect(events).toStrictEqual([
      {
        event: "media_request_failed",
        requestId: response.headers.get("x-request-id"),
        loginStage: stage,
        category,
      },
    ]);
    expect(commit).toHaveBeenCalledTimes(stage === "login_commit" ? 1 : 0);
  },
);

test("a transient Plex failure does not consume the login or disclose the provider response", async () => {
  const { plex, events, commit, poll } = await setup();
  const access = plex.resolveServerAccess;
  plex.resolveServerAccess = () =>
    Promise.reject(
      new MediaError("plex_unavailable", "private transport detail", 502),
    );
  const failed = await poll();
  expect(failed.status).toBe(502);
  expect(failed.headers.has("set-cookie")).toBe(false);
  expect(await failed.text()).not.toContain("private");
  expect(events).toStrictEqual([
    {
      event: "media_request_failed",
      requestId: failed.headers.get("x-request-id"),
      loginStage: "library_access",
      category: "plex_unavailable",
    },
  ]);
  expect(commit).not.toHaveBeenCalled();
  plex.resolveServerAccess = access;
  const recovered = await poll();
  expect(recovered.status).toBe(200);
  expect(recovered.headers.get("set-cookie")).toContain(
    "__Host-media-session=",
  );
  expect(commit).toHaveBeenCalledOnce();
});

test("pending login, rate limiting and denied library access retain their original responses", async () => {
  const { plex, events, commit, poll } = await setup();
  const resolve = plex.resolvePin;
  plex.resolvePin = () => Promise.resolve(null);
  const pending = await poll();
  expect(pending.status).toBe(202);
  plex.resolvePin = () =>
    Promise.reject(new MediaError("plex_unavailable", "Limited", 429));
  const limited = await poll();
  expect(limited.status).toBe(429);
  plex.resolvePin = resolve;
  plex.resolveServerAccess = () => Promise.resolve(null);
  const denied = await poll();
  expect(denied.status).toBe(403);
  expect(events).toStrictEqual([]);
  expect(commit).not.toHaveBeenCalled();
});

test("a fresh login checks scoped library access once and stops before creating a session on refusal", async () => {
  const { plex, commit, events, poll } = await setup();
  const access = vi.fn<PlexAuthentication["resolveServerAccess"]>(() =>
    Promise.reject(
      new MediaError("plex_login_access_denied", "Access refused", 403),
    ),
  );
  plex.resolveServerAccess = access;
  const response = await poll();
  expect(response.status).toBe(403);
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(access).toHaveBeenCalledExactlyOnceWith("private-account", "login");
  expect(commit).not.toHaveBeenCalled();
  expect(events).toStrictEqual([]);
});

test("a consumed login remains a conflict and cannot be replayed by the commit handler", async () => {
  const { commit, events, poll } = await setup();
  commit.mockRejectedValue(
    new MediaError("login_consumed", "Login consumed", 409),
  );
  const response = await poll();
  expect(response.status).toBe(409);
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(commit).toHaveBeenCalledOnce();
  expect(events).toStrictEqual([]);
});

test("start prepares the login slot before calling Plex and passes the pre-generated loginId to createPin", async () => {
  const { dependencies } = fixture();
  const order: string[] = [];
  const saved: Parameters<AuthStore["saveLogin"]>[0][] = [];
  const now = new Date("2026-12-28T12:00:00.000Z");
  const prepareLoginSlot = vi.fn(async (at: Date) => {
    order.push(`prepare:${at.toISOString()}`);
  });
  const createPin = vi.fn(async (loginId?: string) => {
    order.push(`createPin:${loginId ?? "missing"}`);
    return {
      id: 99,
      code: "PIN99",
      authorizationUrl: `https://app.plex.tv/auth#?forwardUrl=${encodeURIComponent(`${headers.Origin}/?plex_login=${loginId ?? ""}`)}`,
      deviceState: "private-device",
      expiresAt: new Date(now.getTime() + 60_000),
    };
  });
  const store: AuthStore = {
    prepareLoginSlot,
    async saveLogin(login) {
      order.push(`saveLogin:${login.id}`);
      saved.push(login);
    },
    getLogin: unexpected,
    completeLogin: unexpected,
    getSession: unexpected,
    revokeSession: unexpected,
    updateCredential: unexpected,
    updateAccess: unexpected,
  };
  const plex: PlexAuthentication = {
    createPin,
    resolvePin: unexpected,
    resolveServerAccess: unexpected,
    refresh: unexpected,
    resolveServerToken: unexpected,
  };
  dependencies.auth = new MediaAuth(
    store,
    plex,
    new CredentialCipher(Buffer.alloc(32).toString("base64")),
    { ownerAccountId: "owner", sessionLifetimeMs: 60_000, clock: () => now },
  );
  const app = createMediaApp(dependencies);

  const response = await app.request("/api/v1/auth/plex/start", {
    method: "POST",
    headers: { Origin: headers.Origin },
  });
  expect(response.status).toBe(201);
  const body = z
    .object({ id: z.string(), authorizationUrl: z.string() })
    .parse(await response.json());
  expect(saved).toHaveLength(1);
  expect(saved[0]?.id).toBe(body.id);
  expect(createPin).toHaveBeenCalledExactlyOnceWith(body.id);
  expect(order).toEqual([
    `prepare:${now.toISOString()}`,
    `createPin:${body.id}`,
    `saveLogin:${body.id}`,
  ]);
  expect(body.authorizationUrl).toContain(encodeURIComponent(body.id));

  // If prepareLoginSlot rejects (e.g. active-login cap), Plex is never contacted.
  prepareLoginSlot.mockRejectedValueOnce(
    new MediaError("too_many_logins", "Too many pending logins", 429),
  );
  const capped = await app.request("/api/v1/auth/plex/start", {
    method: "POST",
    headers: { Origin: headers.Origin },
  });
  expect(capped.status).toBe(429);
  expect(capped.headers.has("set-cookie")).toBe(false);
  expect(createPin).toHaveBeenCalledTimes(1);
  expect(saved).toHaveLength(1);
});
