import { describe, expect, test, vi } from "vitest";
import { createFixtureCategorizer } from "@shepherdjerred/orange/server/categorizer/fixture.ts";
import { NOOP_ORANGE_ANALYTICS } from "@shepherdjerred/orange/server/analytics.ts";
import { createFixtureHnProxy } from "@shepherdjerred/orange/server/hn-proxy/fixture.ts";
import { createFixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import { createHnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import { MemoryHnStore } from "@shepherdjerred/orange/server/store-memory.ts";
import { seedFixtureRankSnapshots } from "@shepherdjerred/orange/fixture-server.ts";
import {
  MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
  MAX_CUSTOM_FOLDERS_PER_ACCOUNT,
} from "@shepherdjerred/orange/shared/categories.ts";
import { createHnTrpcRouters } from "./router.ts";

const AI = "preset:ai-llms";
const SYSTEMS = "preset:systems-low-level";
const AI_STORY_ID = 40_001_006;
const DATABASES = {
  name: "Databases",
  promptText: "Stories about SQLite or PostgreSQL",
};

async function setup(customEnabled = true) {
  const store = new MemoryHnStore();
  const upstream = createFixtureHnUpstream();
  const behavior = {
    loginEnabled: () => Promise.resolve(true),
    writesEnabled: () => Promise.resolve(true),
    rankSnapshotEnabled: () => Promise.resolve(true),
    loginAllowlist: () => Promise.resolve([]),
    categorizationEnabled: () => Promise.resolve(true),
    customCategoriesEnabled: () => Promise.resolve(customEnabled),
    articleEnrichmentEnabled: () => Promise.resolve(true),
  };
  await seedFixtureRankSnapshots(store, upstream);
  const categorizer = createFixtureCategorizer({
    store,
    upstream,
    behavior,
    metrics: createHnMetrics(),
  });
  await categorizer.runCycle();
  const { appRouter } = createHnTrpcRouters({
    store,
    upstream,
    proxy: createFixtureHnProxy(upstream),
    behavior,
    categorizer,
    analytics: NOOP_ORANGE_ANALYTICS,
    secrets: {
      cookieEncryptionKey: Buffer.alloc(32, 1),
      sessionHmacKey: Buffer.alloc(32, 2),
      machineToken: "test-machine-token",
    },
  });
  const context = {
    clientIp: "127.0.0.1",
    userAgent: null,
    setSessionCookie: vi.fn(),
    clearSessionCookie: vi.fn(),
  };
  const signIn = async (hnUsername: string) => {
    const account = await store.upsertAccountLogin({
      hnUsername,
      encryptedHnCookie: "sealed",
      hnKarma: 1,
    });
    const session = await store.createSession({
      accountId: account.id,
      tokenHash: hnUsername,
      userAgent: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    return appRouter.createCaller({ ...context, viewer: { account, session } });
  };
  return {
    categorizer,
    signIn,
    visitor: appRouter.createCaller({ ...context, viewer: null }),
  };
}

describe("signed-out visitors", () => {
  test("see the presets and scores but cannot save anything", async () => {
    const { visitor } = await setup();
    const { rules, folders, paused } = await visitor.categories.list();
    expect(rules).toHaveLength(12);
    expect(rules.every((rule) => rule.action === "OFF")).toBe(true);
    expect(folders).toEqual([]);
    expect(paused).toEqual({ custom: false, all: false });

    const feed = await visitor.feeds.list({ kind: "top" });
    const story = feed.items.find((item) => item.id === AI_STORY_ID);
    expect(story?.categoryScores.map((score) => score.ruleId)).toContain(AI);
    expect(JSON.stringify(feed)).not.toContain("excerpt");

    await expect(
      visitor.categories.setPrefs({
        prefs: [{ ruleId: AI, action: "HIDE", threshold: "BROAD" }],
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      visitor.categories.createRule(DATABASES),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("custom categories", () => {
  test("are scored right away and stay private to their owner", async () => {
    const { signIn, categorizer } = await setup();
    const alice = await signIn("alice");
    const bob = await signIn("bob");
    const { id, backfill } = await alice.categories.createRule(DATABASES);
    expect(backfill).toBe("started");
    await categorizer.idle();

    const mine = await alice.categories.list();
    const rule = mine.rules.find((entry) => entry.id === id);
    expect(rule?.recentMatchCount).toBeGreaterThan(0);

    const theirs = await bob.categories.list();
    expect(theirs.rules.some((entry) => entry.id === id)).toBe(false);
    await expect(
      bob.categories.updateRule({ id, ...DATABASES }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      bob.categories.setPrefs({
        prefs: [{ ruleId: id, action: "HIDE", threshold: "BROAD" }],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await bob.categories.deleteRule({ id })).toEqual({ deleted: false });
    expect(await alice.categories.deleteRule({ id })).toEqual({
      deleted: true,
    });
  });

  test("stop at the per-account limit", async () => {
    const { signIn } = await setup();
    const alice = await signIn("alice");
    for (let i = 0; i < MAX_CUSTOM_CATEGORIES_PER_ACCOUNT; i += 1) {
      await alice.categories.createRule({
        name: `Category ${String(i)}`,
        promptText: `Stories about topic ${String(i)}`,
      });
    }
    await expect(alice.categories.createRule(DATABASES)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  test("can be deleted, but not added, while the flag is off", async () => {
    const { signIn } = await setup(false);
    const alice = await signIn("alice");
    await expect(alice.categories.createRule(DATABASES)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await alice.categories.deleteRule({ id: "gone" })).toEqual({
      deleted: false,
    });
  });
});

describe("folders", () => {
  const folder = {
    name: "Deep tech",
    includeRuleIds: [SYSTEMS, AI],
    excludeRuleIds: [],
    sortMode: "TOP" as const,
    pinnedInNav: true,
  };

  test("collect included topics and drop excluded ones", async () => {
    const { signIn } = await setup();
    const alice = await signIn("alice");
    const { id, slug } = await alice.categories.createFolder(folder);
    const both = await alice.categories.folderFeed({ slug });
    expect(both?.items.map((item) => item.id)).toContain(AI_STORY_ID);

    await alice.categories.updateFolder({
      ...folder,
      id,
      includeRuleIds: [SYSTEMS],
      excludeRuleIds: [AI],
      sortMode: "CHRONO",
    });
    const systems = await alice.categories.folderFeed({ slug });
    const times = systems?.items.map((item) => item.time) ?? [];
    expect(times.length).toBeGreaterThan(0);
    expect(times).toEqual(times.toSorted((a, b) => b - a));
    expect(systems?.items.map((item) => item.id)).not.toContain(AI_STORY_ID);

    const bob = await signIn("bob");
    expect(await bob.categories.folderFeed({ slug })).toBeNull();
  });

  test("reject unknown topics and stop at the limit", async () => {
    const { signIn } = await setup();
    const alice = await signIn("alice");
    await expect(
      alice.categories.createFolder({ ...folder, includeRuleIds: ["nope"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (let i = 0; i < MAX_CUSTOM_FOLDERS_PER_ACCOUNT; i += 1) {
      await alice.categories.createFolder({
        ...folder,
        name: `Folder ${String(i)}`,
      });
    }
    await expect(alice.categories.createFolder(folder)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
