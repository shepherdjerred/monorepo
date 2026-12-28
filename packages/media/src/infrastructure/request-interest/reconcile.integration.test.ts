import { setTimeout as delay } from "node:timers/promises";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PrismaClient } from "#generated/prisma/client.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { reconcileRequestInterests } from "./reconcile.ts";

function createLoggedClient(connectionString: string) {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log: [{ emit: "event", level: "query" }],
  });
}

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
let logged: ReturnType<typeof createLoggedClient>;
const queries: string[] = [];

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
  logged = createLoggedClient(cluster.url);
  logged.$on("query", (event) => {
    queries.push(event.query);
  });
}, 60_000);

afterAll(async () => {
  if (logged !== undefined) await logged.$disconnect();
  if (cluster !== undefined) await cluster.close();
});

function cursorBefore(uuid: string): string {
  const previousHex = (BigInt(`0x${uuid.replaceAll("-", "")}`) - 1n)
    .toString(16)
    .padStart(32, "0");
  return `${previousHex.slice(0, 8)}-${previousHex.slice(8, 12)}-${previousHex.slice(12, 16)}-${previousHex.slice(16, 20)}-${previousHex.slice(20)}`;
}

async function createRequestFixture(noticeEventId: string | null = null) {
  const db = cluster.database;
  return db.$transaction(async (tx) => {
    const user = await tx.mediaUser.create({
      data: {
        plexAccountId: `plex-${crypto.randomUUID()}`,
        displayName: "Reconcile tester",
      },
    });
    const media = await tx.mediaItem.create({
      data: { kind: "movie", title: `Movie ${crypto.randomUUID()}` },
    });
    await lockDefaultScopes(tx, [{ mediaId: media.id, edition: "default" }], {
      createMissing: true,
    });
    const request = await tx.mediaRequest.create({
      data: {
        mediaId: media.id,
        userId: user.id,
        keepingPolicy: "temporary",
        interestNoticeEventId: noticeEventId,
      },
    });
    return { db, user, media, request };
  });
}

test("reconcileRequestInterests locks default scope and MediaRequest FOR UPDATE before reading the request", async () => {
  const f = await createRequestFixture();
  queries.length = 0;
  const result = await reconcileRequestInterests(logged, {
    cursor: cursorBefore(f.request.id),
  });
  expect(result).toEqual({ processed: 1, nextCursor: f.request.id });
  const outerSelect = queries[0] ?? "";
  expect(outerSelect).toContain('"MediaRequest"');
  expect(outerSelect).toContain('"mediaId"');
  const txQueries = queries.slice(1);
  const intentLock = txQueries.findIndex(
    (sql) => sql.includes('"MediaIntent"') && sql.includes("FOR UPDATE"),
  );
  const requestLock = txQueries.findIndex(
    (sql) => sql.includes('"MediaRequest"') && sql.includes("FOR UPDATE"),
  );
  const requestRead = txQueries.findIndex(
    (sql) => sql.includes('"MediaRequest"') && !sql.includes("FOR UPDATE"),
  );
  expect(intentLock).toBeGreaterThan(-1);
  expect(requestLock).toBeGreaterThan(intentLock);
  expect(requestRead).toBeGreaterThan(requestLock);
});

test("reconcileRequestInterests retries a real PostgreSQL Serializable write conflict and succeeds", async () => {
  const f = await createRequestFixture(crypto.randomUUID());
  queries.length = 0;
  let competing: Promise<void> | undefined;
  const { promise: lockAcquired, resolve: held } =
    Promise.withResolvers<boolean>();
  const result = await reconcileRequestInterests(logged, {
    cursor: cursorBefore(f.request.id),
    refreshNotice: async () => {
      competing = f.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "MediaRequest" WHERE id=${f.request.id} FOR UPDATE`;
        held(true);
        await delay(120);
        await tx.mediaRequest.update({
          where: { id: f.request.id },
          data: { version: { increment: 1 } },
        });
      });
      await lockAcquired;
      return true;
    },
  });
  await competing;
  expect(result).toEqual({ processed: 1, nextCursor: f.request.id });
  const intentLocks = queries.filter(
    (sql) => sql.includes('"MediaIntent"') && sql.includes("FOR UPDATE"),
  );
  expect(intentLocks.length).toBeGreaterThanOrEqual(2);
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({ where: { id: f.request.id } }),
  ).toMatchObject({
    version: 2,
    interestNoticeEventId: null,
    interestState: "following",
  });
});

test("reconcileRequestInterests handles concurrently deleted requests and media gracefully", async () => {
  const deletedRequest = await createRequestFixture(crypto.randomUUID());
  expect(
    await reconcileRequestInterests(deletedRequest.db, {
      cursor: cursorBefore(deletedRequest.request.id),
      refreshNotice: async () => {
        await deletedRequest.db.mediaRequest.delete({
          where: { id: deletedRequest.request.id },
        });
        return false;
      },
    }),
  ).toEqual({ processed: 1, nextCursor: deletedRequest.request.id });

  const deletedMedia = await createRequestFixture(crypto.randomUUID());
  expect(
    await reconcileRequestInterests(deletedMedia.db, {
      cursor: cursorBefore(deletedMedia.request.id),
      refreshNotice: async () => {
        await deletedMedia.db.mediaRequest.delete({
          where: { id: deletedMedia.request.id },
        });
        await deletedMedia.db.mediaIntent.deleteMany({
          where: { mediaId: deletedMedia.media.id },
        });
        await deletedMedia.db.mediaItem.delete({
          where: { id: deletedMedia.media.id },
        });
        return false;
      },
    }),
  ).toEqual({ processed: 1, nextCursor: deletedMedia.request.id });
});
