import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import {
  authorizeRequester,
  RECORDED_ACCESS_MAX_AGE_MS,
  REQUESTER_ACCESS_MAX_AGE_MS,
} from "#infrastructure/requester-authorization.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { queryFixtureDatabase } from "#testing/query-client.ts";
import { statementCounter } from "#infrastructure/statement-count.test-support.ts";
import { assertSponsorAuthority } from "./sponsor.ts";

const SERVER = "fixture-server";
const SECTIONS = Array.from({ length: 50 }, (_, index) => String(index + 1));

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
}, 60_000);
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await cluster.close();
});

async function account(role: "owner" | "member", verifiedAt = new Date()) {
  return cluster.database.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: role,
      role,
      plexIdentity: {
        create: {
          serverMachineId: SERVER,
          serverAccountId: crypto.randomUUID(),
          kind: "account",
          permittedSectionIds: SECTIONS,
          permittedMediaKinds: ["series"],
          verifiedAt,
        },
      },
    },
  });
}

/** Every episode sits in its own library, so no check of one episode covers another. */
async function season(count: number) {
  const db = cluster.database;
  const series = await db.mediaItem.create({
    data: { kind: "series", title: "Shared season" },
  });
  const episodes = await db.mediaItem.createManyAndReturn({
    data: Array.from({ length: count }, (_, index) => ({
      kind: "episode",
      title: `Episode ${String(index + 1)}`,
      parentId: series.id,
      seasonNumber: 1,
      episodeNumber: index + 1,
      externalIds: { plexSectionId: String(index + 1) },
    })),
  });
  const mediaIds = episodes.map((episode) => episode.id);
  await db.$transaction((tx) =>
    lockDefaultScopes(
      tx,
      mediaIds.map((id) => defaultScope(id)),
      { createMissing: true },
    ),
  );
  return mediaIds;
}

async function sponsorship(
  mediaIds: string[],
  sponsorId: string,
  commandUserId: string,
  recordedAttemptId?: string,
) {
  const db = cluster.database;
  const [primary] = mediaIds;
  if (primary === undefined) throw new Error("Season has no episodes");
  const request = await db.mediaRequest.create({
    data: { mediaId: primary, userId: sponsorId },
  });
  const operation = await db.operation.create({
    data: {
      kind: "acquire_release",
      targetId: primary,
      userId: commandUserId,
      payload: {},
    },
  });
  return (tx: Prisma.TransactionClient) =>
    assertSponsorAuthority(tx, {
      authority: {
        userId: sponsorId,
        actorId: sponsorId,
        serverMachineId: SERVER,
      },
      sponsorRequestId: request.id,
      operationId: operation.id,
      mediaIds,
      ...(recordedAttemptId === undefined ? {} : { recordedAttemptId }),
    });
}

const denied = { code: "plex_library_access_required" };

/** Holds an authorization open, revokes from another connection, and proves the revocation waits. */
async function expectRevocationToWait(
  id: string,
  access: "libraries" | "account",
  authorize: (tx: Prisma.TransactionClient) => Promise<unknown>,
) {
  const db = cluster.database;
  let settled = false;
  const revoke = async () => {
    await (access === "libraries"
      ? db.plexIdentityMapping.update({
          where: { userId: id },
          data: { permittedSectionIds: [] },
        })
      : db.mediaUser.update({ where: { id }, data: { restricted: true } }));
    settled = true;
  };
  const blockedWriters = async () => {
    const rows = await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database()
        AND cardinality(pg_blocking_pids(pid)) > 0`;
    return rows.length;
  };
  const revocation = await db.$transaction(
    async (tx) => {
      await authorize(tx);
      const pending = revoke();
      await expect.poll(blockedWriters, { timeout: 10_000 }).toBe(1);
      expect(settled).toBe(false);
      await authorize(tx);
      // Wrapped, because returning the promise itself would wait for it here.
      return { pending };
    },
    { timeout: 30_000 },
  );
  await revocation.pending;
  expect(settled).toBe(true);
  await expect(db.$transaction(authorize)).rejects.toMatchObject({
    code: access === "libraries" ? denied.code : "requests_restricted",
  });
}

test("checking a sponsor and an owner sends the same number of statements for 2 and 40 episodes", async () => {
  const sponsor = await account("member");
  const owner = await account("owner");
  const small = await sponsorship(await season(2), sponsor.id, owner.id);
  const large = await sponsorship(await season(40), sponsor.id, owner.id);
  const statements = statementCounter(cluster.url);
  try {
    const expected = await statements.count(small);
    expect(expected).toBeGreaterThan(0);
    expect(await statements.count(large)).toBe(expected);
  } finally {
    await statements.close();
  }
});

test.each(["sponsor", "owner"] as const)(
  "one episode outside the %s's libraries rejects the whole season",
  async (outsider) => {
    const db = cluster.database;
    const people = {
      sponsor: await account("member"),
      owner: await account("owner"),
    };
    const authorize = await sponsorship(
      await season(5),
      people.sponsor.id,
      people.owner.id,
    );
    await expect(db.$transaction(authorize)).resolves.toBeUndefined();
    // Each episode takes a turn as the outsider, whatever order the rows arrive in.
    for (const outside of SECTIONS.slice(0, 5)) {
      await db.plexIdentityMapping.update({
        where: { userId: people[outsider].id },
        data: {
          permittedSectionIds: SECTIONS.filter((id) => id !== outside),
        },
      });
      await expect(db.$transaction(authorize)).rejects.toMatchObject(denied);
    }
  },
);

test.each(["sponsor", "owner"] as const)(
  "the other requester's current access does not cover a stale or restricted %s",
  async (outsider) => {
    const db = cluster.database;
    const people = {
      sponsor: await account("member"),
      owner: await account("owner"),
    };
    const authorize = await sponsorship(
      await season(3),
      people.sponsor.id,
      people.owner.id,
    );
    const { id } = people[outsider];
    await db.plexIdentityMapping.update({
      where: { userId: id },
      data: {
        verifiedAt: new Date(Date.now() - REQUESTER_ACCESS_MAX_AGE_MS - 1000),
      },
    });
    await expect(db.$transaction(authorize)).rejects.toMatchObject(denied);
    await db.plexIdentityMapping.update({
      where: { userId: id },
      data: { verifiedAt: new Date() },
    });
    await db.mediaUser.update({ where: { id }, data: { restricted: true } });
    await expect(db.$transaction(authorize)).rejects.toMatchObject({
      code: "requests_restricted",
    });
  },
);

test("a download approved earlier outlasts a long import, but not a revoked account", async () => {
  const db = cluster.database;
  const sponsor = await account("member");
  const owner = await account("owner");
  const authorize = await sponsorship(
    await season(1),
    sponsor.id,
    owner.id,
    crypto.randomUUID(),
  );
  const verified = async (verifiedAt: Date | null) => {
    await db.plexIdentityMapping.updateMany({
      where: { userId: { in: [sponsor.id, owner.id] } },
      data: { verifiedAt },
    });
  };
  await verified(new Date(Date.now() - REQUESTER_ACCESS_MAX_AGE_MS - 1000));
  await expect(db.$transaction(authorize)).resolves.toBeUndefined();
  await verified(new Date(Date.now() - RECORDED_ACCESS_MAX_AGE_MS - 1000));
  await expect(db.$transaction(authorize)).rejects.toMatchObject(denied);
  await verified(null);
  await expect(db.$transaction(authorize)).rejects.toMatchObject(denied);
});

test("an authorized member cannot stand in for the owner", async () => {
  const sponsor = await account("member");
  const member = await account("member");
  const authorize = await sponsorship(await season(3), sponsor.id, member.id);
  await expect(cluster.database.$transaction(authorize)).rejects.toMatchObject({
    code: "forbidden",
  });
});

test("several sponsors in one transaction are each checked on their own access", async () => {
  const db = cluster.database;
  const owner = await account("owner");
  const mediaIds = await season(4);
  const sponsors: {
    allowed: boolean;
    authorize: (tx: Prisma.TransactionClient) => Promise<void>;
  }[] = [];
  for (const allowed of [true, false, true]) {
    const sponsor = await account("member");
    if (!allowed)
      await db.plexIdentityMapping.update({
        where: { userId: sponsor.id },
        data: { permittedSectionIds: SECTIONS.slice(1) },
      });
    sponsors.push({
      allowed,
      authorize: await sponsorship(mediaIds, sponsor.id, owner.id),
    });
  }
  await db.$transaction(async (tx) => {
    for (const { allowed, authorize } of sponsors) {
      const outcome = expect(authorize(tx));
      await (allowed
        ? outcome.resolves.toBeUndefined()
        : outcome.rejects.toMatchObject(denied));
    }
  });
});

test.each(["sponsor", "owner"] as const)(
  "access of the %s that expires partway through a season is rejected",
  async (expiring) => {
    const db = cluster.database;
    // Each look at the clock costs one second. The expiring requester has 100
    // seconds left: enough for one episode, not for fifty that are each checked.
    const start = Date.now();
    const verifiedAt = (role: "sponsor" | "owner") =>
      new Date(
        role === expiring
          ? start - REQUESTER_ACCESS_MAX_AGE_MS + 100_000
          : start,
      );
    const sponsor = await account("member", verifiedAt("sponsor"));
    const owner = await account("owner", verifiedAt("owner"));
    const short = await sponsorship(await season(1), sponsor.id, owner.id);
    const long = await sponsorship(await season(50), sponsor.id, owner.id);
    const tickingClock = () => {
      let now = start;
      vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    };
    tickingClock();
    await expect(db.$transaction(short)).resolves.toBeUndefined();
    vi.restoreAllMocks();
    tickingClock();
    await expect(db.$transaction(long)).rejects.toMatchObject(denied);
  },
);

test.each([
  ["sponsor", "libraries"],
  ["sponsor", "account"],
  ["owner", "libraries"],
  ["owner", "account"],
] as const)(
  "revoking the %s's %s waits until the season's authorization commits",
  async (revoked, access) => {
    const people = {
      sponsor: await account("member"),
      owner: await account("owner"),
    };
    const { id } = people[revoked];
    const authorize = await sponsorship(
      await season(3),
      people.sponsor.id,
      people.owner.id,
    );
    await expectRevocationToWait(id, access, authorize);
  },
);

// assertSponsorAuthority also locks these rows itself, which would hide a lock missing here.
test.each(["libraries", "account"] as const)(
  "authorizeRequester alone makes revoking the %s wait until it commits",
  async (access) => {
    const requester = await account("member");
    await expectRevocationToWait(requester.id, access, (tx) =>
      authorizeRequester(tx, requester, requester.id, {
        kind: "episode",
        serverMachineId: SERVER,
        sectionId: "1",
      }),
    );
  },
);

test("a Plex mapping committed after the lock was taken is not used by that authorization", async () => {
  const db = cluster.database;
  const sponsor = await account("member");
  const owner = await account("owner");
  const authorize = await sponsorship(await season(3), sponsor.id, owner.id);
  const { userId, ...mapping } = await db.plexIdentityMapping.delete({
    where: { userId: sponsor.id },
  });
  let created = 0;
  // The first plain user read follows the locking selects.
  const racing = queryFixtureDatabase(db, {
    query: {
      mediaUser: {
        findUnique: async ({ args, query }) => {
          if (created === 0) {
            created += 1;
            await db.plexIdentityMapping.create({
              data: { userId, ...mapping },
            });
          }
          return query(args);
        },
      },
    },
  });
  await expect(racing.$transaction(authorize)).rejects.toMatchObject(denied);
  expect(created).toBe(1);
  await expect(db.$transaction(authorize)).resolves.toBeUndefined();
});
