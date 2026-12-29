import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PlexPermissionSnapshot } from "#application/plex-access.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { PrismaAuthStore } from "./auth-store.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
}, 60_000);

afterAll(async () => {
  if (cluster !== undefined) await cluster.close();
});

describe("PrismaAuthStore hot-path queries", () => {
  test("getSession loads session, user, and Plex credential in one Prisma query", async () => {
    const db = cluster.database;
    const user = await db.mediaUser.create({
      data: {
        plexAccountId: `plex-${crypto.randomUUID()}`,
        displayName: "Single Query User",
        role: "member",
      },
    });
    await db.credential.create({
      data: {
        userId: user.id,
        kind: "plex",
        ciphertext: "encrypted-plex-credential",
      },
    });
    const expiresAt = new Date("2026-12-30T00:00:00.000Z");
    const sessionId = `session-${crypto.randomUUID()}`;
    await db.mediaSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        csrfHash: "csrf-hash-1",
        expiresAt,
      },
    });

    const credentialSpy = vi.spyOn(db.credential, "findUniqueOrThrow");
    const store = new PrismaAuthStore(db);
    const result = await store.getSession(
      sessionId,
      new Date("2026-12-28T00:00:00.000Z"),
    );

    expect(credentialSpy).not.toHaveBeenCalled();
    expect(result).toEqual({
      actor: {
        id: user.id,
        plexAccountId: user.plexAccountId,
        displayName: user.displayName,
        role: "member",
        restricted: false,
        canKeepPermanent: false,
        version: 0,
      },
      csrfHash: "csrf-hash-1",
      encryptedCredential: "encrypted-plex-credential",
      expiresAt,
    });
    expect(
      await store.getSession(sessionId, new Date("2026-12-31T00:00:00.000Z")),
    ).toBeNull();
    credentialSpy.mockRestore();
  });

  test("updateAccess skips FOR UPDATE write transaction when scope is unchanged within 60 seconds", async () => {
    const db = cluster.database;
    let clock = new Date("2026-12-28T12:00:00.000Z");
    const store = new PrismaAuthStore(db, () => clock);
    const user = await db.mediaUser.create({
      data: {
        plexAccountId: `plex-${crypto.randomUUID()}`,
        displayName: "Cooldown User",
        role: "member",
      },
    });
    const access: PlexPermissionSnapshot = {
      accountId: user.plexAccountId,
      serverMachineId: "server-1",
      permittedSectionIds: ["1", "2"],
      permittedMediaKinds: ["movie", "series"],
      plexRestricted: false,
    };

    const txSpy = vi.spyOn(db, "$transaction");
    // Initial write creates PlexIdentityMapping inside a write transaction.
    await store.updateAccess(user.id, access);
    expect(txSpy).toHaveBeenCalledTimes(1);

    // Within 60s with identical scope (different array order): skips write tx completely.
    clock = new Date("2026-12-28T12:00:30.000Z");
    await store.updateAccess(user.id, {
      ...access,
      permittedSectionIds: ["2", "1"],
      permittedMediaKinds: ["series", "movie"],
    });
    expect(txSpy).toHaveBeenCalledTimes(1);

    // At 60s: refreshes verifiedAt via write tx.
    clock = new Date("2026-12-28T12:01:00.000Z");
    await store.updateAccess(user.id, access);
    expect(txSpy).toHaveBeenCalledTimes(2);
    const refreshed = await db.plexIdentityMapping.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(refreshed.verifiedAt).toEqual(clock);

    // Scope change within 60s: immediately runs write tx and bumps user version.
    clock = new Date("2026-12-28T12:01:10.000Z");
    const updated = await store.updateAccess(user.id, {
      ...access,
      permittedSectionIds: ["1"],
      permittedMediaKinds: ["movie"],
    });
    expect(txSpy).toHaveBeenCalledTimes(3);
    expect(updated.version).toBe(1);
    txSpy.mockRestore();
  });

  test("prepareLoginSlot prunes expired logins and sessions and enforces the 100 active-login cap", async () => {
    const db = cluster.database;
    const store = new PrismaAuthStore(db);
    await db.plexLogin.deleteMany();

    const now = new Date("2026-12-29T00:00:00.000Z");
    const expired = new Date("2026-12-28T23:59:59.000Z");
    const active = new Date("2026-12-29T00:10:00.000Z");

    const user = await db.mediaUser.create({
      data: {
        plexAccountId: `plex-prune-${crypto.randomUUID()}`,
        displayName: "Prune User",
        role: "member",
      },
    });
    const expiredSessionId = `expired-session-${crypto.randomUUID()}`;
    const activeSessionId = `active-session-${crypto.randomUUID()}`;
    await db.mediaSession.createMany({
      data: [
        {
          id: expiredSessionId,
          userId: user.id,
          csrfHash: "csrf-expired",
          expiresAt: expired,
        },
        {
          id: activeSessionId,
          userId: user.id,
          csrfHash: "csrf-active",
          expiresAt: active,
        },
      ],
    });
    await db.plexLogin.createMany({
      data: [
        {
          id: `expired-login-${crypto.randomUUID()}`,
          pinId: "1",
          pinCode: "EXP1",
          browserHash: "hash-exp",
          encryptedDevice: "dev-exp",
          expiresAt: expired,
        },
        {
          id: `boundary-login-${crypto.randomUUID()}`,
          pinId: "2",
          pinCode: "EXP2",
          browserHash: "hash-eq",
          encryptedDevice: "dev-eq",
          expiresAt: now,
        },
        ...Array.from({ length: 99 }, (_, index) => ({
          id: `active-login-${String(index)}-${crypto.randomUUID()}`,
          pinId: String(100 + index),
          pinCode: `ACT${String(index)}`,
          browserHash: `hash-${String(index)}`,
          encryptedDevice: `dev-${String(index)}`,
          expiresAt: active,
        })),
      ],
    });

    // 99 active + 2 expired: prunes expired logins & sessions, then allows the 100th slot.
    await expect(store.prepareLoginSlot(now)).resolves.toBeUndefined();
    expect(await db.plexLogin.count()).toBe(99);
    expect(
      await db.mediaSession.findUnique({ where: { id: expiredSessionId } }),
    ).toBeNull();
    expect(
      await db.mediaSession.findUnique({ where: { id: activeSessionId } }),
    ).not.toBeNull();

    // Add the 100th active login; next prepareLoginSlot rejects with 429 too_many_logins.
    await db.plexLogin.create({
      data: {
        id: `active-login-100-${crypto.randomUUID()}`,
        pinId: "200",
        pinCode: "ACT100",
        browserHash: "hash-100",
        encryptedDevice: "dev-100",
        expiresAt: active,
      },
    });
    await expect(store.prepareLoginSlot(now)).rejects.toMatchObject({
      code: "too_many_logins",
      status: 429,
    });

    // Once active logins expire, prepareLoginSlot prunes them and succeeds again.
    await expect(store.prepareLoginSlot(active)).resolves.toBeUndefined();
    expect(await db.plexLogin.count()).toBe(0);
  });
});
