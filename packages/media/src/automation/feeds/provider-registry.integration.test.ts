import { expect, test } from "vitest";
import {
  DatabaseProviderRegistry,
  ProviderAdmissionDeferred,
} from "#automation/providers.ts";
import { automationTestHarness } from "#testing/automation.ts";

const h = automationTestHarness();

async function fixture() {
  const db = h.database();
  const credential = await db.credential.create({
    data: {
      kind: "provider:privatehd",
      ciphertext: authentication("first"),
    },
  });
  await db.mediaProvider.upsert({
    where: { id: "privatehd" },
    create: { id: "privatehd", enabled: true, credentialId: credential.id },
    update: {
      enabled: true,
      credentialId: credential.id,
      configuration: {},
      lastError: null,
    },
  });
  await db.providerLease.deleteMany({ where: { providerId: "privatehd" } });
  return { db, credential };
}

function authentication(password: string) {
  return h.cipher.encrypt(
    JSON.stringify({ username: "synthetic", password, pid: "synthetic" }),
    "provider:privatehd",
  );
}

async function elapsed() {
  await h.database().providerLease.update({
    where: { providerId: "privatehd" },
    data: { nextAllowedAt: new Date(Date.now() - 1) },
  });
}

function recent(registry: DatabaseProviderRegistry) {
  return registry.withProvider("privatehd", (client) => {
    if (client.recent === undefined)
      throw new Error("Private provider is missing its recent reader");
    return client.recent({ page: 1 });
  });
}

test("default pacing defers after login and reuses only the token across fresh leases", async () => {
  const { db } = await fixture();
  const calls: string[] = [];
  const owners: string[] = [];
  const registry = new DatabaseProviderRegistry(db, h.cipher, async (url) => {
    calls.push(url.pathname);
    const lease = await db.providerLease.findUniqueOrThrow({
      where: { providerId: "privatehd" },
    });
    if (lease.ownerId === null) throw new Error("Request has no lease owner");
    owners.push(lease.ownerId);
    return url.pathname.endsWith("/auth")
      ? Response.json({ token: "synthetic-session" })
      : Response.json({ data: [] });
  });
  await expect(recent(registry)).rejects.toMatchObject({
    kind: "rate-limited",
    retryAfterSeconds: 30,
  });
  expect(calls).toEqual(["/api/v1/jackett/auth"]);
  const deferred = await db.providerLease.findUniqueOrThrow({
    where: { providerId: "privatehd" },
  });
  expect(deferred.ownerId).toBeNull();
  expect(deferred.leaseUntil).toBeNull();
  expect(deferred.nextAllowedAt.getTime()).toBeGreaterThan(Date.now());
  await elapsed();
  await expect(recent(registry)).resolves.toEqual({
    candidates: [],
    scanned: 0,
    nextPage: null,
  });
  await elapsed();
  await recent(registry);
  expect(calls).toEqual([
    "/api/v1/jackett/auth",
    "/api/v1/jackett/torrents",
    "/api/v1/jackett/torrents",
  ]);
  expect(new Set(owners).size).toBe(3);
  expect(
    await db.mediaProvider.findUniqueOrThrow({ where: { id: "privatehd" } }),
  ).toMatchObject({ lastError: null });
});

test("credential rotation and rejected tokens require a new paced login", async () => {
  const { db, credential } = await fixture();
  let logins = 0;
  let rejectToken = false;
  const tokens: (string | null)[] = [];
  const registry = new DatabaseProviderRegistry(db, h.cipher, (url, init) => {
    if (url.pathname.endsWith("/auth")) {
      logins++;
      return Promise.resolve(
        Response.json({ token: `synthetic-${String(logins)}` }),
      );
    }
    tokens.push(new Headers(init.headers).get("authorization"));
    return Promise.resolve(
      rejectToken
        ? new Response(null, { status: 401 })
        : Response.json({ data: [] }),
    );
  });
  await expect(recent(registry)).rejects.toMatchObject({
    kind: "rate-limited",
  });
  await elapsed();
  await recent(registry);
  await db.credential.update({
    where: { id: credential.id },
    data: { ciphertext: authentication("rotated") },
  });
  await elapsed();
  await expect(recent(registry)).rejects.toMatchObject({
    kind: "rate-limited",
  });
  expect(logins).toBe(2);
  await elapsed();
  rejectToken = true;
  await expect(recent(registry)).rejects.toMatchObject({
    kind: "authentication",
  });
  await elapsed();
  rejectToken = false;
  await expect(recent(registry)).rejects.toMatchObject({
    kind: "rate-limited",
  });
  expect(logins).toBe(3);
  await elapsed();
  await recent(registry);
  expect(tokens).toEqual([
    "Bearer synthetic-1",
    "Bearer synthetic-2",
    "Bearer synthetic-3",
  ]);
});

test.each([
  [401, "session_expired", null],
  [412, "session_expired", null],
  [403, undefined, "authentication"],
])(
  "a session refused with %i after it worked",
  async (status, admission, lastError) => {
    const { db } = await fixture();
    let logins = 0;
    let refused = false;
    const registry = new DatabaseProviderRegistry(db, h.cipher, (url) => {
      if (url.pathname.endsWith("/auth")) {
        logins++;
        return Promise.resolve(Response.json({ token: "synthetic" }));
      }
      return Promise.resolve(
        refused ? new Response(null, { status }) : Response.json({ data: [] }),
      );
    });
    const failure = async () => {
      await elapsed();
      return await recent(registry).then(
        () => null,
        (error: unknown) => error,
      );
    };
    await expect(recent(registry)).rejects.toMatchObject({
      kind: "rate-limited",
    });
    expect(await failure()).toBeNull();
    refused = true;
    expect(await failure()).toMatchObject(
      admission === undefined ? { kind: "authentication" } : { admission },
    );
    expect(
      await db.mediaProvider.findUniqueOrThrow({ where: { id: "privatehd" } }),
    ).toMatchObject({ lastError });
    // The next call signs in again. If that session is refused too, it is real.
    await failure();
    expect(logins).toBe(2);
    expect(await failure()).toMatchObject({ kind: "authentication" });
    expect(logins).toBe(2);
  },
);

test("an active provider lease blocks another registry before any authentication", async () => {
  const { db } = await fixture();
  const held = await db.providerLease.create({
    data: {
      providerId: "privatehd",
      ownerId: "another-worker",
      leaseUntil: new Date(Date.now() + 60_000),
      nextAllowedAt: new Date(Date.now() - 1),
    },
  });
  const registry = new DatabaseProviderRegistry(db, h.cipher, () => {
    throw new Error("A contending worker must not issue HTTP requests");
  });
  await expect(recent(registry)).rejects.toMatchObject({
    admission: "lease_busy",
    retryAfterSeconds: expect.any(Number),
  });
  expect(
    await db.providerLease.findUniqueOrThrow({
      where: { providerId: "privatehd" },
    }),
  ).toEqual(held);
});

test("local cooldown reports its stored eligibility without issuing HTTP or changing the lease", async () => {
  const { db } = await fixture();
  const retryAt = new Date(Date.now() + 120_000);
  const held = await db.providerLease.create({
    data: { providerId: "privatehd", nextAllowedAt: retryAt },
  });
  const registry = new DatabaseProviderRegistry(db, h.cipher, () => {
    throw new Error("A cooling provider must not issue HTTP requests");
  });
  await expect(recent(registry)).rejects.toBeInstanceOf(
    ProviderAdmissionDeferred,
  );
  await expect(recent(registry)).rejects.toMatchObject({
    admission: "cooldown",
    retryAt,
    retryAfterSeconds: expect.any(Number),
  });
  expect(
    await db.providerLease.findUniqueOrThrow({
      where: { providerId: "privatehd" },
    }),
  ).toEqual(held);
});
