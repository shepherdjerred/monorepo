import path from "node:path";
import {
  currentDatabaseOwner,
  databaseUrlFromAdmin,
  ensureSharedPostgres,
  envWithPostgresBin,
  ownerCommentSql,
  psqlMaintenanceCommandsAsync,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { PrismaClient } from "#generated/prisma/client.ts";
import { createDatabaseAdapter } from "@shepherdjerred/orange/db.ts";
import { PrismaHnStore } from "./store-prisma.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");

async function applyMigrationsOrDrop(
  databaseUrl: string,
  drop: () => Promise<void>,
): Promise<void> {
  const result = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ DATABASE_URL: databaseUrl }),
  });
  if (result.exitCode === 0) return;
  await drop();
  throw new Error(
    `hn prisma migrate deploy failed: ${result.stderr || result.stdout}`,
  );
}

async function createMigratedTestDatabase(): Promise<{
  readonly databaseUrl: string;
  readonly drop: () => Promise<void>;
}> {
  const { superUrl } = ensureSharedPostgres();
  const suffix = crypto.randomUUID().replaceAll("-", "");
  const dbName = `hn_integration_${suffix}`;
  const databaseUrl = databaseUrlFromAdmin(superUrl, dbName);
  const drop = async (): Promise<void> => {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
      { adminUrl: superUrl },
    );
  };
  await psqlMaintenanceCommandsAsync(
    [
      `CREATE DATABASE "${dbName}"`,
      ownerCommentSql(dbName, currentDatabaseOwner()),
    ],
    { adminUrl: superUrl },
  );
  await applyMigrationsOrDrop(databaseUrl, drop);
  return { databaseUrl, drop };
}

let dropDatabase: (() => Promise<void>) | undefined;
let admin: PrismaClient | undefined;
let store: PrismaHnStore | undefined;

function requireStore(): PrismaHnStore {
  if (store === undefined) {
    throw new Error("PrismaHnStore was not initialized");
  }
  return store;
}

function requireAdmin(): PrismaClient {
  if (admin === undefined) {
    throw new Error("Admin PrismaClient was not initialized");
  }
  return admin;
}

beforeAll(async () => {
  const database = await createMigratedTestDatabase();
  dropDatabase = database.drop;
  admin = new PrismaClient({
    adapter: createDatabaseAdapter(database.databaseUrl),
  });
  store = new PrismaHnStore(database.databaseUrl);
});

beforeEach(async () => {
  const db = requireAdmin();
  await db.$executeRawUnsafe(
    'TRUNCATE "orange_sessions", "hn_user_notes", "hn_story_visits", "hn_saved_items", "hn_hidden_items", "hn_upvoted_items", "hn_mute_filters", "hn_story_rank_snapshots", "hn_accounts" CASCADE',
  );
});

afterAll(async () => {
  await store?.close();
  await admin?.$disconnect();
  await dropDatabase?.();
});

describe("PrismaHnStore accounts, sessions, and viewer data", () => {
  test("ping, Account, and Session lifecycle with tenant isolation", async () => {
    const s = requireStore();
    expect(await s.ping()).toBe(true);

    const acc1 = await s.upsertAccountLogin({
      hnUsername: "Alice",
      encryptedHnCookie: '{"v":1}',
      hnKarma: 500,
    });
    const acc2 = await s.upsertAccountLogin({
      hnUsername: "Bob",
      encryptedHnCookie: '{"v":1}',
      hnKarma: 100,
    });

    expect(acc1.hnUsernameLower).toBe("alice");
    const byUsername = await s.findAccountByUsername("ALICE");
    const byId = await s.findAccountById(acc1.id);
    expect(byUsername?.id).toBe(acc1.id);
    expect(byId?.hnKarma).toBe(500);

    const updatedAcc = await s.upsertAccountLogin({
      hnUsername: "Alice",
      encryptedHnCookie: '{"v":2}',
      hnKarma: null,
    });
    expect(updatedAcc.id).toBe(acc1.id);
    expect(updatedAcc.hnKarma).toBe(500);
    expect(updatedAcc.encryptedHnCookie).toBe('{"v":2}');

    await s.markHnSessionValid(acc1.id, false);
    const invalidated = await s.findAccountById(acc1.id);
    expect(invalidated?.hnSessionValid).toBe(false);

    await s.updateAccountCookie(acc1.id, '{"v":3}', true);
    await s.markHnSynced(acc1.id, 525);
    const syncedAcc = await s.findAccountById(acc1.id);
    expect(syncedAcc?.hnSessionValid).toBe(true);
    expect(syncedAcc?.hnKarma).toBe(525);
    expect(syncedAcc?.hnSyncedAt).not.toBeNull();

    const prefs = await s.updatePreferences(acc1.id, {
      theme: "dark",
      chronoFilter: "top10",
    });
    expect(prefs.theme).toBe("dark");
    expect(prefs.chronoFilter).toBe("top10");
    expect(prefs.defaultHome).toBe("top");

    const future = new Date(Date.now() + 3_600_000);
    const past = new Date(Date.now() - 1000);
    const sess1 = await s.createSession({
      accountId: acc1.id,
      tokenHash: "hash-1",
      userAgent: "Browser/1",
      expiresAt: future,
    });
    const sess2 = await s.createSession({
      accountId: acc1.id,
      tokenHash: "hash-2",
      userAgent: "Browser/2",
      expiresAt: future,
    });
    await s.createSession({
      accountId: acc1.id,
      tokenHash: "hash-expired",
      userAgent: "Old",
      expiresAt: past,
    });

    expect(await s.findSessionByTokenHash("hash-expired")).toBeNull();
    const found1 = await s.findSessionByTokenHash("hash-1");
    expect(found1?.session.id).toBe(sess1.id);
    expect(found1?.account.id).toBe(acc1.id);

    expect(await s.revokeSession(acc2.id, sess1.id)).toBe(false);
    const listed = await s.listSessions(acc1.id, sess1.id);
    expect(listed).toHaveLength(2);
    expect(listed.find((x) => x.id === sess1.id)?.current).toBe(true);

    await s.deleteAccountSessions(acc1.id, sess1.id);
    expect(await s.findSessionByTokenHash("hash-2")).toBeNull();
    expect(await s.findSessionByTokenHash("hash-1")).not.toBeNull();

    await s.deleteSession(sess1.id);
    expect(await s.findSessionByTokenHash("hash-1")).toBeNull();
    expect(sess2.id).not.toBe(sess1.id);
  });

  test("UserNote, StoryVisit, SavedItem, HiddenItem, UpvotedItem, MuteFilter, and ViewerOverlay", async () => {
    const s = requireStore();
    const acc = await s.upsertAccountLogin({
      hnUsername: "reader",
      encryptedHnCookie: '{"v":1}',
      hnKarma: 10,
    });

    const note1 = await s.upsertUserNote(acc.id, {
      targetUsername: "PG",
      note: "Essays",
      tag: "yc",
      color: "AMBER",
      muted: false,
    });
    const note1Updated = await s.upsertUserNote(acc.id, {
      targetUsername: "pg",
      note: "Updated note",
      tag: "founder",
      color: "GREEN",
      muted: true,
    });
    expect(note1Updated.id).toBe(note1.id);
    const fetchedNote = await s.getUserNote(acc.id, "PG");
    expect(fetchedNote?.note).toBe("Updated note");
    expect(await s.listUserNotes(acc.id)).toHaveLength(1);

    const visit1 = await s.upsertStoryVisit(acc.id, 1001, 15, 5000);
    expect(visit1.visitedCount).toBe(1);
    expect(visit1.maxSeenCommentId).toBe(5000);

    const visit2 = await s.upsertStoryVisit(acc.id, 1001, 20, 4000);
    expect(visit2.visitedCount).toBe(2);
    expect(visit2.lastCommentCount).toBe(20);
    expect(visit2.maxSeenCommentId).toBe(5000);

    const visit3 = await s.upsertStoryVisit(acc.id, 1001, 25, 6500);
    expect(visit3.visitedCount).toBe(3);
    expect(visit3.maxSeenCommentId).toBe(6500);

    await s.setSavedItem(acc.id, {
      itemId: 1001,
      kind: "BOOKMARK",
      saved: true,
      titleSnapshot: "Story One",
      urlSnapshot: "https://example.com",
      authorSnapshot: "pg",
    });
    await s.mergeSyncedFavorites(acc.id, [1001, 1002, 1002]);
    expect(await s.listSavedItems(acc.id, "BOOKMARK")).toHaveLength(1);
    expect(await s.listSavedItems(acc.id, "HN_FAVORITE")).toHaveLength(2);
    expect(await s.listSavedItems(acc.id)).toHaveLength(3);

    await s.setUpvotedItem(acc.id, 1001, true);
    await s.mergeSyncedUpvotes(acc.id, [1001, 1003]);
    await s.setHiddenItem(acc.id, 1004, true, false);
    await s.setHiddenItem(acc.id, 1004, true, true);

    const filterA = await s.addMuteFilter(acc.id, "DOMAIN", " Example.COM ");
    const filterADup = await s.addMuteFilter(acc.id, "DOMAIN", "example.com");
    expect(filterADup.id).toBe(filterA.id);
    expect(filterA.pattern).toBe("example.com");

    const overlay = await s.getViewerOverlay(
      acc.id,
      [1001, 1002, 1003, 1004],
      ["PG", "unknown"],
    );
    expect(overlay.notesByUsernameLower.get("pg")?.tag).toBe("founder");
    expect(overlay.visitsByItemId.get(1001)?.maxSeenCommentId).toBe(6500);
    expect(overlay.upvotedIds.has(1001)).toBe(true);
    expect(overlay.upvotedIds.has(1003)).toBe(true);
    expect(overlay.bookmarkedIds.has(1001)).toBe(true);
    expect(overlay.favoritedIds.has(1002)).toBe(true);
    expect(overlay.hiddenIds.has(1004)).toBe(true);
    expect(overlay.muteFilters).toHaveLength(1);

    expect(await s.deleteUserNote(acc.id, "pg")).toBe(true);
    expect(await s.deleteUserNote(acc.id, "pg")).toBe(false);
    expect(await s.removeMuteFilter(acc.id, filterA.id)).toBe(true);
  });
});

describe("PrismaHnStore StoryRankSnapshot and Chrono filtering", () => {
  test("preserves bestRank monotonicity, clears dropped currentRanks, and filters Chrono", async () => {
    const s = requireStore();
    const t1 = new Date("2026-03-01T10:00:00.000Z");
    const t2 = new Date("2026-03-01T11:00:00.000Z");
    const t3 = new Date("2026-03-01T12:00:00.000Z");
    const t4 = new Date("2026-03-01T13:00:00.000Z");
    const t5 = new Date("2026-03-01T14:00:00.000Z");

    await s.upsertStoryRankSnapshots(
      [
        {
          itemId: 10,
          title: "Climbing Story",
          url: "https://example.com/10",
          domain: "example.com",
          by: "alice",
          storyTime: t1,
          rank: 12,
          currentRank: 12,
          score: 50,
          descendants: 10,
        },
        {
          itemId: 20,
          title: "Dropped Story",
          url: null,
          domain: null,
          by: "bob",
          storyTime: t2,
          rank: 25,
          currentRank: 25,
          score: 30,
          descendants: 5,
        },
      ],
      true,
    );

    await s.upsertStoryRankSnapshots(
      [
        {
          itemId: 10,
          title: "Climbing Story",
          url: "https://example.com/10",
          domain: "example.com",
          by: "alice",
          storyTime: t1,
          rank: 3,
          currentRank: 3,
          score: 210,
          descendants: 80,
        },
      ],
      true,
    );

    await s.upsertStoryRankSnapshots(
      [
        {
          itemId: 10,
          title: "Climbing Story",
          url: "https://example.com/10",
          domain: "example.com",
          by: "alice",
          storyTime: t1,
          rank: 18,
          currentRank: 18,
          score: 220,
          descendants: 90,
        },
        {
          itemId: 30,
          title: "Top 50pct Story",
          url: null,
          domain: null,
          by: "carol",
          storyTime: t3,
          rank: 14,
          currentRank: 14,
          score: 110,
          descendants: 40,
        },
        {
          itemId: 40,
          title: "Top 20 Story",
          url: null,
          domain: null,
          by: "dave",
          storyTime: t4,
          rank: 19,
          currentRank: 19,
          score: 90,
          descendants: 25,
        },
        {
          itemId: 50,
          title: "Page Two Story",
          url: null,
          domain: null,
          by: "eve",
          storyTime: t5,
          rank: 35,
          currentRank: 35,
          score: 40,
          descendants: 12,
        },
      ],
      true,
    );

    expect(await s.countStoryRankSnapshots()).toBe(5);
    const bestRanks = await s.getBestRanksByIds([10, 20, 30, 40, 50]);
    expect(bestRanks.get(10)).toBe(3);
    expect(bestRanks.get(20)).toBe(25);

    const all = await s.listChronoStories({ filter: "all", limit: 20 });
    expect(all.map((r) => r.itemId)).toEqual([50, 40, 30, 20, 10]);
    expect(all.find((r) => r.itemId === 10)).toMatchObject({
      bestRank: 3,
      currentRank: 18,
    });
    expect(all.find((r) => r.itemId === 20)).toMatchObject({
      bestRank: 25,
      currentRank: null,
    });

    const top10 = await s.listChronoStories({ filter: "top10", limit: 20 });
    expect(top10.map((r) => r.itemId)).toEqual([10]);

    const top50 = await s.listChronoStories({ filter: "top50pct", limit: 20 });
    expect(top50.map((r) => r.itemId)).toEqual([30, 10]);

    const top20 = await s.listChronoStories({ filter: "top20", limit: 20 });
    expect(top20.map((r) => r.itemId)).toEqual([40, 30, 10]);

    const homepage = await s.listChronoStories({
      filter: "homepage",
      limit: 20,
    });
    expect(homepage.map((r) => r.itemId)).toEqual([40, 30, 20, 10]);

    const cursorPage = await s.listChronoStories({
      filter: "all",
      beforeTime: t4,
      limit: 2,
    });
    expect(cursorPage.map((r) => r.itemId)).toEqual([30, 20]);
  });
});
