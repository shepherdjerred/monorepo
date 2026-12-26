import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
  MAX_CUSTOM_FOLDERS_PER_ACCOUNT,
} from "@shepherdjerred/orange/shared/categories.ts";
import { PRESET_CATEGORIES } from "@shepherdjerred/orange/shared/preset-categories.ts";
import {
  CategoryLimitError,
  type CreateCategoryFolderInput,
  type UpsertStoryEnrichmentInput,
} from "./store-category-types.ts";
import type { PrismaHnStore } from "./store-prisma.ts";
import { createStoreTestDatabase } from "./store-test-database.ts";

let database:
  | {
      readonly admin: PrismaClient;
      readonly store: PrismaHnStore;
      readonly close: () => Promise<void>;
    }
  | undefined;

function requireDatabase() {
  if (database === undefined) throw new Error("Database was not initialized");
  return database;
}

async function createAccount(username: string): Promise<string> {
  const account = await requireDatabase().store.upsertAccountLogin({
    hnUsername: username,
    encryptedHnCookie: '{"v":1}',
    hnKarma: 1,
  });
  return account.id;
}

function rule(name: string) {
  return { name, promptText: `Stories about ${name}` };
}

function folder(
  overrides: Partial<CreateCategoryFolderInput> = {},
): CreateCategoryFolderInput {
  return {
    name: "Reading",
    includeRuleIds: ["preset:ai-llms"],
    excludeRuleIds: [],
    sortMode: "TOP",
    pinnedInNav: false,
    ...overrides,
  };
}

function enrichment(
  overrides: Partial<UpsertStoryEnrichmentInput> = {},
): UpsertStoryEnrichmentInput {
  return {
    hnItemId: 1,
    url: "https://x.com/alice/status/1",
    canonicalUrl: null,
    domain: "x.com",
    contentSource: "fxtwitter",
    extractedTitle: "Alice on X",
    excerpt: "Hello",
    contentHash: "hash-1",
    mirrors: [
      {
        kind: "gift",
        label: "gift link",
        url: "https://example.com/a?gift=1",
        sourceCommentId: 42,
      },
    ],
    tweetPreview: {
      authorName: "Alice",
      authorHandle: "alice",
      text: "Hello 😀",
      createdAt: null,
      likes: 3,
      reposts: null,
      replies: 0,
      hasMedia: false,
      mediaAlt: null,
      isThread: false,
      source: "fxtwitter",
    },
    commentScanCount: 5,
    ...overrides,
  };
}

function rejectedReasons(results: readonly PromiseSettledResult<unknown>[]) {
  return results.flatMap((result): unknown[] =>
    result.status === "rejected" ? [result.reason] : [],
  );
}

beforeAll(async () => {
  database = await createStoreTestDatabase();
});

beforeEach(async () => {
  await requireDatabase().admin.$executeRawUnsafe(
    'TRUNCATE "hn_accounts", "orange_category_rules", "orange_story_enrichments", "orange_story_category_scores", "orange_llm_spend_ledger" CASCADE',
  );
});

afterAll(async () => {
  await database?.close();
});

describe("category rules", () => {
  test("installing presets twice restores them without duplicates", async () => {
    const { admin, store } = requireDatabase();
    await store.ensurePresetCategoryRules();
    await admin.categoryRule.update({
      where: { id: "preset:ai-llms" },
      data: { name: "Stale name" },
    });
    await store.ensurePresetCategoryRules();

    const rules = await store.listCategoryRules(null);
    expect(rules.map((entry) => entry.name)).toEqual(
      PRESET_CATEGORIES.map((preset) => preset.name),
    );
  });

  test("custom rules can be created, updated, and deleted", async () => {
    const { store } = requireDatabase();
    const alice = await createAccount("alice");
    const first = await store.createCustomCategoryRule(alice, rule("Rust"));
    const second = await store.createCustomCategoryRule(alice, rule("rust!"));
    expect([first.slug, second.slug]).toEqual(["rust", "rust-2"]);

    const updated = await store.updateCustomCategoryRule(alice, first.id, {
      name: "Zig",
      promptText: "  Stories about Zig  ",
    });
    expect(updated).toMatchObject({
      id: first.id,
      slug: "zig",
      promptText: "Stories about Zig",
    });
    expect(updated?.normalizedHash).not.toBe(first.normalizedHash);

    expect(await store.deleteCustomCategoryRule(alice, first.id)).toBe(true);
    expect(await store.deleteCustomCategoryRule(alice, first.id)).toBe(false);
    const remaining = await store.listCategoryRules(alice);
    expect(remaining.map((entry) => entry.id)).toEqual([second.id]);
  });

  test("accounts cannot see or change each other's rules or presets", async () => {
    const { store } = requireDatabase();
    await store.ensurePresetCategoryRules();
    const alice = await createAccount("alice");
    const bob = await createAccount("bob");
    const { id } = await store.createCustomCategoryRule(alice, rule("Rust"));

    const bobRules = await store.listCategoryRules(bob);
    expect(bobRules).toHaveLength(PRESET_CATEGORIES.length);
    for (const target of [id, "preset:ai-llms"]) {
      expect(
        await store.updateCustomCategoryRule(bob, target, { name: "Mine" }),
      ).toBeNull();
      expect(await store.deleteCustomCategoryRule(bob, target)).toBe(false);
    }
    const active = await store.listAllActiveCategoryRules();
    expect(active).toHaveLength(PRESET_CATEGORIES.length + 1);
  });

  test("the custom rule limit holds for simultaneous requests", async () => {
    const { store } = requireDatabase();
    const alice = await createAccount("alice");
    const results = await Promise.allSettled(
      Array.from({ length: MAX_CUSTOM_CATEGORIES_PER_ACCOUNT + 1 }, (_, i) =>
        store.createCustomCategoryRule(alice, rule(`Topic ${String(i)}`)),
      ),
    );
    expect(rejectedReasons(results)).toEqual([expect.any(CategoryLimitError)]);
    expect(await store.listCategoryRules(alice)).toHaveLength(
      MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
    );

    const bob = await createAccount("bob");
    const bobRule = await store.createCustomCategoryRule(bob, rule("Rust"));
    expect(bobRule.position).toBe(0);
  });

  test("preferences update in place and go away with their rule", async () => {
    const { store } = requireDatabase();
    const alice = await createAccount("alice");
    const { id } = await store.createCustomCategoryRule(alice, rule("Rust"));
    await store.upsertAccountCategoryPref(alice, {
      ruleId: id,
      action: "TAG",
      threshold: "BROAD",
      tagColor: "BLUE",
    });
    await store.upsertAccountCategoryPref(alice, {
      ruleId: id,
      action: "HIDE",
      threshold: "STRICT",
    });
    expect(await store.listAccountCategoryPrefs(alice)).toMatchObject([
      { ruleId: id, action: "HIDE", threshold: "STRICT", tagColor: "BLUE" },
    ]);

    await store.deleteCustomCategoryRule(alice, id);
    expect(await store.listAccountCategoryPrefs(alice)).toEqual([]);
  });
});

describe("category folders", () => {
  test("folders get unique slugs and stay private to their account", async () => {
    const { store } = requireDatabase();
    const alice = await createAccount("alice");
    const bob = await createAccount("bob");
    const first = await store.createCategoryFolder(
      alice,
      folder({ includeRuleIds: ["a", "b", "a"], excludeRuleIds: ["c"] }),
    );
    const second = await store.createCategoryFolder(alice, folder());
    expect([first.slug, second.slug]).toEqual(["reading", "reading-2"]);
    expect(first.includeRuleIds).toEqual(["a", "b"]);

    expect(
      await store.updateCategoryFolder(bob, first.id, { name: "Mine" }),
    ).toBeNull();
    expect(await store.deleteCategoryFolder(bob, first.id)).toBe(false);
    expect(await store.listCategoryFolders(bob)).toEqual([]);

    const updated = await store.updateCategoryFolder(alice, first.id, {
      sortMode: "CHRONO",
      pinnedInNav: true,
      position: 9,
    });
    expect(updated).toMatchObject({
      slug: "reading",
      sortMode: "CHRONO",
      pinnedInNav: true,
      excludeRuleIds: ["c"],
    });
    const listed = await store.listCategoryFolders(alice);
    expect(listed.map((entry) => entry.id)).toEqual([second.id, first.id]);
    expect(await store.deleteCategoryFolder(alice, first.id)).toBe(true);
  });

  test("the folder limit holds for simultaneous requests", async () => {
    const { store } = requireDatabase();
    const alice = await createAccount("alice");
    const results = await Promise.allSettled(
      Array.from({ length: MAX_CUSTOM_FOLDERS_PER_ACCOUNT + 1 }, () =>
        store.createCategoryFolder(alice, folder()),
      ),
    );
    expect(rejectedReasons(results)).toEqual([expect.any(CategoryLimitError)]);
    const folders = await store.listCategoryFolders(alice);
    expect(new Set(folders.map((entry) => entry.slug)).size).toBe(
      MAX_CUSTOM_FOLDERS_PER_ACCOUNT,
    );
  });
});

describe("story enrichment, scores, and spend", () => {
  test("enrichment round-trips and keeps categorizedAt when refreshed", async () => {
    const { store } = requireDatabase();
    const input = enrichment();
    const created = await store.upsertStoryEnrichment(input);
    expect(created).toMatchObject(input);
    expect(created.categorizedAt).toBeNull();

    const categorizedAt = new Date("2026-01-02T03:04:05.678Z");
    await store.markStoryCategorized(1, categorizedAt);
    const refreshed = enrichment({
      tweetPreview: null,
      mirrors: [],
      contentHash: "hash-2",
    });
    await store.upsertStoryEnrichment(refreshed);

    const stored = await store.getStoryEnrichmentsByIds([1, 1, 999]);
    expect([...stored.keys()]).toEqual([1]);
    expect(stored.get(1)).toMatchObject({ ...refreshed, categorizedAt });
  });

  test("scores dedupe, overwrite, and filter by hash", async () => {
    const { store } = requireDatabase();
    const base = { hnItemId: 1, predicateHash: "ai", model: "m1" };
    const written = await store.upsertStoryCategoryScores([
      { ...base, probability: 0.1 },
      { ...base, probability: 0.4 },
      { ...base, predicateHash: "web", probability: 0.9 },
      { ...base, hnItemId: 2, probability: 0.7 },
    ]);
    expect(written).toBe(3);
    await store.upsertStoryCategoryScores([
      { ...base, model: "m2", probability: 0.6 },
    ]);
    expect(await store.upsertStoryCategoryScores([])).toBe(0);

    const all = await store.getStoryCategoryScoresByIds([1, 2, 3]);
    expect([...all.keys()].toSorted((a, b) => a - b)).toEqual([1, 2]);
    expect(all.get(1)).toMatchObject([
      { predicateHash: "web", probability: 0.9 },
      { predicateHash: "ai", probability: 0.6, model: "m2" },
    ]);
    const onlyAi = await store.getStoryCategoryScoresByIds([1], ["ai"]);
    expect(onlyAi.get(1)).toHaveLength(1);
    const none = await store.getStoryCategoryScoresByIds([1], []);
    expect(none.size).toBe(0);
  });

  test("recent matches count by hash, time, and probability", async () => {
    const { store } = requireDatabase();
    const since = new Date("2026-01-02T00:00:00Z");
    const old = new Date("2026-01-01T23:59:59Z");
    const score = (hnItemId: number, probability: number, at = since) => ({
      hnItemId,
      predicateHash: "ai",
      model: "m",
      probability,
      evaluatedAt: at,
    });
    await store.upsertStoryCategoryScores([
      score(1, 0.5),
      score(2, 0.9),
      score(3, 0.49),
      score(4, 0.9, old),
    ]);
    const balanced = await store.countRecentScoreMatchesByHash(
      ["ai", "unused"],
      since,
    );
    expect([...balanced]).toEqual([
      ["ai", 2],
      ["unused", 0],
    ]);
    const strict = await store.countRecentScoreMatchesByHash(
      ["ai"],
      since,
      0.8,
    );
    expect(strict.get("ai")).toBe(1);
  });

  test("monthly spend adds up only the requested month", async () => {
    const { store } = requireDatabase();
    for (const [monthKey, estimatedUsd] of [
      ["2026-01", 1.25],
      ["2026-01", 0.5],
      ["2026-02", 9],
    ] as const) {
      await store.recordLlmSpend({
        monthKey,
        workload: "cycle",
        storyCount: 1,
        predicateCount: 1,
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        estimatedUsd,
      });
    }
    expect(await store.getMonthlyLlmSpendUsd("2026-01")).toBeCloseTo(1.75);
    expect(await store.getMonthlyLlmSpendUsd("2026-03")).toBe(0);
  });
});
