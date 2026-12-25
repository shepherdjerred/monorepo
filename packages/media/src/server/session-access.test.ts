import { expect, test, vi } from "vitest";
import type { AuthStore, PlexAuthentication } from "#application/auth.ts";
import { MediaAuth } from "#application/media-auth.ts";
import { CredentialCipher, tokenHash } from "#application/security.ts";
import { createMediaApp } from "./app.ts";
import { actor, fixture, headers } from "./http.test-support.ts";

type Access = Awaited<ReturnType<PlexAuthentication["resolveServerAccess"]>>;

function unexpected(): never {
  throw new Error("Not used");
}

function setup() {
  const { dependencies } = fixture();
  const cipher = new CredentialCipher(Buffer.alloc(32).toString("base64"));
  const clock = { now: new Date("2026-12-25T18:00:00.000Z") };
  const access: Access = {
    accountId: actor.plexAccountId,
    serverMachineId: "fixture",
    serverToken: "server",
    permittedSectionIds: ["1"],
    permittedMediaKinds: ["movie"],
    plexRestricted: false,
  };
  const askPlex = vi.fn((): Promise<Access> => Promise.resolve(access));
  let open = true;
  const session = {
    actor,
    csrfHash: tokenHash(headers["X-CSRF-Token"]),
    encryptedCredential: cipher.encrypt(
      JSON.stringify({ token: "t", serverToken: "server", deviceState: "d" }),
      `plex:${actor.plexAccountId}`,
    ),
  };
  const store: AuthStore = {
    saveLogin: unexpected,
    getLogin: unexpected,
    completeLogin: unexpected,
    updateCredential: unexpected,
    getSession: () => Promise.resolve(open ? session : null),
    revokeSession: () => {
      open = false;
      return Promise.resolve();
    },
    updateAccess: () => Promise.resolve(actor),
  };
  dependencies.auth = new MediaAuth(
    store,
    {
      createPin: unexpected,
      resolvePin: unexpected,
      resolveServerToken: unexpected,
      refresh: unexpected,
      resolveServerAccess: askPlex,
    },
    cipher,
    {
      ownerAccountId: "owner",
      sessionLifetimeMs: 60_000,
      clock: () => clock.now,
    },
  );
  const app = createMediaApp(dependencies);
  const get = async (path: string) => {
    const response = await app.request(path, { headers });
    return response.status;
  };
  const read = () => get("/api/v1/requests");
  return {
    app,
    askPlex,
    get,
    read,
    reads: (count: number) =>
      Promise.all(Array.from({ length: count }, () => read())),
    later: (seconds: number) => {
      clock.now = new Date(clock.now.getTime() + seconds * 1000);
    },
  };
}

test("a page of pictures asks Plex about the account once", async () => {
  const { askPlex, reads, later } = setup();
  expect(new Set(await reads(60))).toEqual(new Set([200]));
  expect(new Set(await reads(60))).toEqual(new Set([200]));
  expect(askPlex).toHaveBeenCalledTimes(1);

  later(61);
  await reads(5);
  expect(askPlex).toHaveBeenCalledTimes(2);
});

test("a page learns at once that access changed", async () => {
  const { askPlex, get, read } = setup();
  await read();
  askPlex.mockResolvedValue(null);
  expect(await get("/api/v1/me")).toBe(403);
  expect(await read()).toBe(401);
});

test("every change asks Plex again", async () => {
  const { app, askPlex, read } = setup();
  await read();
  await app.request("/api/v1/auth/logout", { method: "POST", headers });
  expect(askPlex).toHaveBeenCalledTimes(2);
});

test("an account that lost access is turned away within a minute", async () => {
  const { askPlex, read, reads, later } = setup();
  await read();
  askPlex.mockResolvedValue(null);
  later(61);
  expect(new Set(await reads(5))).toEqual(new Set([403]));
  expect(await read()).toBe(401);
});

test("signing out takes effect at once", async () => {
  const { app, read } = setup();
  expect(await read()).toBe(200);
  await app.request("/api/v1/auth/logout", { method: "POST", headers });
  expect(await read()).toBe(401);
});

test("a check that failed is not remembered", async () => {
  const { askPlex, read } = setup();
  askPlex.mockRejectedValueOnce(new Error("Plex is away"));
  expect(await read()).toBe(500);
  expect(await read()).toBe(200);
});
