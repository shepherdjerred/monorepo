import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { PrismaMediaCommands } from "./commands.ts";
import { PrismaAuthStore } from "./auth-store.ts";

function authorizationHarness() {
  let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
  let owner: MediaActor;
  let member: MediaActor;
  beforeAll(async () => {
    cluster = await startMediaTestPostgres();
    owner = await cluster.database.mediaUser.create({
      data: { plexAccountId: "100", displayName: "Owner", role: "owner" },
    });
    member = await cluster.database.mediaUser.create({
      data: { plexAccountId: "200", displayName: "Member", role: "member" },
    });
  }, 60_000);
  afterAll(async () => {
    await cluster.close();
  });
  async function fixture() {
    const db = cluster.database;
    await db.mediaRuntimeState.update({
      where: { id: "singleton" },
      data: { mode: "active", recoveryEpoch: 3, version: 7 },
    });
    for (const user of [owner, member]) {
      await db.mediaUser.update({
        where: { id: user.id },
        data: { restricted: false, role: user.role },
      });
      const permission = {
        kind: "account",
        homeUserId: null,
        serverMachineId: "fixture",
        permittedSectionIds: ["1", "2"],
        permittedMediaKinds: ["movie", "series"],
        plexRestricted: false,
        verifiedAt: new Date(),
      };
      await db.plexIdentityMapping.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...permission },
        update: permission,
      });
    }
    const media = await db.mediaItem.create({
      data: {
        kind: "movie",
        title: "Restored film",
        externalIds: { plexSectionId: "1" },
        availability: "available",
      },
    });
    const rootId = await db.$transaction(async (tx) => {
      const targets = await lockDefaultScopes(tx, [defaultScope(media.id)], {
        createMissing: true,
      });
      const root = targets[0]?.target.editionRootId;
      if (root === undefined || root === null)
        throw new Error("Fixture requires proven lineage");
      await tx.mediaIntent.update({
        where: targetWhere(defaultScope(media.id)),
        data: {
          automationEpoch: 3,
          generation: 4,
          desiredPresence: true,
          monitoring: true,
        },
      });
      return root;
    });
    const claim = await db.mediaRequest.create({
      data: { userId: member.id, mediaId: media.id },
    });
    await db.libraryAsset.create({
      data: {
        path: `/fixture/${media.id}.mkv`,
        editionRootId: rootId,
        sizeBytes: 100,
        checksum: "a".repeat(64),
        owned: true,
        ownershipEpoch: 3,
        state: "published",
        properties: {},
        coverage: { create: { mediaId: media.id, current: true } },
      },
    });
    return { db, owner, member, media, claim };
  }
  return { fixture };
}

const { fixture } = authorizationHarness();
type Fixture = Awaited<ReturnType<typeof fixture>>;

function makeCommands(db: Fixture["db"]) {
  return new PrismaMediaCommands(db, {
    keepDays: 30,
    serverMachineId: "fixture",
  });
}

async function markMemberManagedRestricted(f: Fixture) {
  await f.db.plexIdentityMapping.update({
    where: { userId: f.member.id },
    data: {
      kind: "managed",
      homeUserId: f.member.plexAccountId,
      plexRestricted: true,
    },
  });
}

function findDefaultIntent(f: Fixture) {
  return f.db.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
  });
}

async function expectNoOutboxWrites(f: Fixture) {
  expect(
    await f.db.outboxCommand.count({
      where: { operation: { targetId: f.media.id } },
    }),
  ).toBe(0);
}

async function expectMediaVersionUnchanged(f: Fixture) {
  expect(
    await f.db.mediaItem.findUniqueOrThrow({ where: { id: f.media.id } }),
  ).toMatchObject({ version: 0 });
}

async function runWhileMediaLocked(
  f: Fixture,
  startCommand: () => Promise<unknown>,
  whileWaiting: () => Promise<void>,
) {
  const locked = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const blocker = f.db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "MediaItem" WHERE id = ${f.media.id} FOR UPDATE`;
      locked.resolve(undefined);
      await release.promise;
    },
    { timeout: 10_000 },
  );
  await locked.promise;
  const command = startCommand();
  const outcome = (async () => {
    try {
      await command;
      return "accepted";
    } catch (error) {
      return error;
    }
  })();
  try {
    await expect
      .poll(
        async () => {
          const rows = z
            .array(z.object({ waiting: z.boolean() }))
            .parse(
              await f.db
                .$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%MediaItem%' AND pid <> pg_backend_pid()) AS waiting`,
            );
          return rows[0]?.waiting;
        },
        { timeout: 2000, interval: 10 },
      )
      .toBe(true);
    await whileWaiting();
  } finally {
    release.resolve(undefined);
    await blocker;
  }
  return outcome;
}

test.each(["demoted", "restricted"] as const)(
  "a stale %s owner cannot queue a managed profile request",
  async (change) => {
    const f = await fixture();
    await markMemberManagedRestricted(f);
    const commands = makeCommands(f.db);
    await f.db.mediaIntent.update({
      where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
      data: { automationEpoch: 2 },
    });
    const before = await findDefaultIntent(f);
    await f.db.mediaUser.update({
      where: { id: f.owner.id },
      data: change === "demoted" ? { role: "member" } : { restricted: true },
    });
    await expect(
      commands.createRequest(f.owner, crypto.randomUUID(), {
        mediaId: f.media.id,
        requesterUserId: f.member.id,
        subtitleLanguages: [],
        includeSpecials: false,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      await f.db.mediaRequest.findUniqueOrThrow({ where: { id: f.claim.id } }),
    ).toEqual(f.claim);
    expect(await findDefaultIntent(f)).toEqual(before);
    await expectMediaVersionUnchanged(f);
    await expectNoOutboxWrites(f);
  },
);

test("current unrestricted owner may request for an exactly scoped Plex-restricted managed profile", async () => {
  const f = await fixture();
  await markMemberManagedRestricted(f);
  const commands = makeCommands(f.db);
  const result = await commands.createRequest(f.owner, crypto.randomUUID(), {
    mediaId: f.media.id,
    requesterUserId: f.member.id,
    subtitleLanguages: [],
    includeSpecials: false,
  });
  expect(result).toMatchObject({ status: "queued", requestId: f.claim.id });
  expect(await findDefaultIntent(f)).toMatchObject({
    automationEpoch: 3,
    generation: 5,
  });
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({ where: { id: f.claim.id } }),
  ).toMatchObject({ userId: f.member.id, version: 1 });
});

test("proxy owner restriction committed while createRequest waits on media locks rejects without writes", async () => {
  const f = await fixture();
  await markMemberManagedRestricted(f);
  const outcome = await runWhileMediaLocked(
    f,
    () =>
      makeCommands(f.db).createRequest(f.owner, crypto.randomUUID(), {
        mediaId: f.media.id,
        requesterUserId: f.member.id,
        subtitleLanguages: [],
        includeSpecials: false,
      }),
    async () => {
      await f.db.mediaUser.update({
        where: { id: f.owner.id },
        data: { restricted: true, version: { increment: 1 } },
      });
    },
  );
  expect(outcome).toMatchObject({ status: 403 });
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({ where: { id: f.claim.id } }),
  ).toEqual(f.claim);
  expect(await findDefaultIntent(f)).toMatchObject({ generation: 4 });
  await expectNoOutboxWrites(f);
});

test("access revocation committed while Retry waits on media authority is observed before any renewal", async () => {
  const f = await fixture();
  const outcome = await runWhileMediaLocked(
    f,
    () =>
      makeCommands(f.db).act(f.member, crypto.randomUUID(), f.media.id, {
        action: "retry",
        expectedVersion: 0,
      }),
    async () => {
      await new PrismaAuthStore(f.db).updateAccess(f.member.id, {
        accountId: f.member.plexAccountId,
        serverMachineId: "fixture",
        permittedSectionIds: [],
        permittedMediaKinds: [],
        plexRestricted: false,
      });
    },
  );
  expect(outcome).toMatchObject({ status: 403 });
  await expectMediaVersionUnchanged(f);
  expect(await findDefaultIntent(f)).toMatchObject({ generation: 4 });
  await expectNoOutboxWrites(f);
});

test.each([
  "restricted",
  "revoked",
  "plex_restricted",
  "wrong_section",
] as const)(
  "Retry rejects current %s access despite an earlier effective claim and stale actor",
  async (change) => {
    const f = await fixture();
    const commands = makeCommands(f.db);
    await f.db.mediaIntent.update({
      where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
      data: { automationEpoch: 2 },
    });
    await (change === "restricted"
      ? f.db.mediaUser.update({
          where: { id: f.member.id },
          data: { restricted: true },
        })
      : new PrismaAuthStore(f.db).updateAccess(f.member.id, {
          accountId: f.member.plexAccountId,
          serverMachineId: "fixture",
          permittedSectionIds:
            change === "revoked"
              ? []
              : [change === "wrong_section" ? "2" : "1"],
          permittedMediaKinds: change === "revoked" ? [] : ["movie"],
          plexRestricted: change === "plex_restricted",
        }));
    const before = await findDefaultIntent(f);
    await expect(
      commands.act(f.member, crypto.randomUUID(), f.media.id, {
        action: "retry",
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await findDefaultIntent(f)).toEqual(before);
    await expectMediaVersionUnchanged(f);
    expect(
      await f.db.operation.count({ where: { targetId: f.media.id } }),
    ).toBe(0);
    await expectNoOutboxWrites(f);
    await commands.act(f.member, crypto.randomUUID(), f.media.id, {
      action: "keep",
      expectedVersion: 0,
    });
    expect(await findDefaultIntent(f)).toMatchObject({ automationEpoch: 2 });
    await commands.cancelRequest(
      f.member,
      crypto.randomUUID(),
      f.claim.id,
      f.claim.version,
    );
    expect(
      await f.db.mediaRequest.findUniqueOrThrow({ where: { id: f.claim.id } }),
    ).toMatchObject({ active: false });
  },
);

test("manual release selection uses current owner role and scoped access; protective pin survives revoked library access", async () => {
  const f = await fixture();
  const commands = new PrismaMediaCommands(f.db, {
    keepDays: 30,
    serverMachineId: "fixture",
    movieSectionId: "1",
  });
  const candidate = await f.db.releaseCandidate.create({
    data: {
      providerId: "fixture",
      providerReleaseId: crypto.randomUUID(),
      title: "Candidate",
      attributes: {},
      evaluation: {},
      mediaIds: [f.media.id],
    },
  });
  await f.db.mediaUser.update({
    where: { id: f.owner.id },
    data: { role: "member" },
  });
  await expect(
    commands.act(f.owner, crypto.randomUUID(), f.media.id, {
      action: "select_release",
      releaseId: candidate.id,
      expectedVersion: 0,
    }),
  ).rejects.toMatchObject({ status: 403 });
  await f.db.mediaUser.update({
    where: { id: f.owner.id },
    data: { role: "owner" },
  });
  await new PrismaAuthStore(f.db).updateAccess(f.owner.id, {
    accountId: f.owner.plexAccountId,
    serverMachineId: "fixture",
    permittedSectionIds: [],
    permittedMediaKinds: [],
    plexRestricted: false,
  });
  await expect(
    commands.act(f.owner, crypto.randomUUID(), f.media.id, {
      action: "select_release",
      releaseId: candidate.id,
      expectedVersion: 0,
    }),
  ).rejects.toMatchObject({ status: 403 });
  expect(await f.db.operation.count({ where: { targetId: f.media.id } })).toBe(
    0,
  );
  await commands.act(f.owner, crypto.randomUUID(), f.media.id, {
    action: "pin",
    expectedVersion: 0,
  });
  expect(
    await f.db.retentionHold.findUniqueOrThrow({
      where: {
        userId_mediaId_edition: {
          userId: f.owner.id,
          mediaId: f.media.id,
          edition: "default",
        },
      },
    }),
  ).toMatchObject({ isPin: true });
});

test("currently scoped Retry grants current intent authority and a new operation", async () => {
  const f = await fixture();
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    data: { automationEpoch: 2 },
  });
  const commands = new PrismaMediaCommands(f.db, {
    keepDays: 30,
    serverMachineId: "fixture",
  });
  const result = await commands.act(f.member, crypto.randomUUID(), f.media.id, {
    action: "retry",
    expectedVersion: 0,
  });
  expect(result.operationId).toBeDefined();
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: 3, generation: 5 });
});
