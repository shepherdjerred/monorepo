import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  initialPromotionState,
  PromotionStateSchema,
  type PromotionState,
} from "#shared/promotion/model.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import { assertPromotionOwnership } from "#activities/promotion/store.ts";
import { checkRedditAccountRead } from "#activities/promotion/access/reddit-account.ts";
import { RedditBrowserReadError } from "#activities/promotion/reddit-discovery/browser-reader.ts";
import {
  readRedditPromotionAccount,
  RedditAccountStateSchema,
  recheckLoggedOutRedditAccount,
  reconcileClosedRedditOwner,
  recordRedditAccountFailure,
  recordRedditAccountSuccess,
  restoreRedditPromotionAccount,
  withRedditPromotionAccount,
  withRedditPromotionAccountRead,
} from "./ownership.ts";

describe("closed Reddit read owners", () => {
  const key = "reddit-outreach/account.json";
  const workflowId = "the-storm-reddit-outreach-workflow-2026-12-04T05:05:00Z";
  const runId = "01a23f71-125e-7ee2-8b9e-8a15aa98a7ed";
  const occurrenceId = `${workflowId}/${runId}`;
  const readOwner = `${occurrenceId}/read`;

  it("marks a read and releases its ownership on normal exit", async () => {
    const store = memoryPromotionStore();
    await withRedditPromotionAccountRead(store, occurrenceId, async () => {
      expect(await readRedditPromotionAccount(store)).toMatchObject({
        owner: readOwner,
      });
    });
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      owner: null,
    });
  });

  it("marks a session verification as read-only without changing its audit ID", async () => {
    const store = memoryPromotionStore();
    await restoreRedditPromotionAccount({
      store,
      owner: occurrenceId,
      reason: "Verify the active login",
      verify: async () => {
        expect(await readRedditPromotionAccount(store)).toMatchObject({
          owner: readOwner,
        });
      },
    });
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      owner: null,
    });
    expect(
      await store.read(
        `reddit-outreach/account-restorations/${encodeURIComponent(occurrenceId)}.json`,
        z.object({ owner: z.string() }),
      ),
    ).toMatchObject({ value: { owner: occurrenceId } });
  });

  it("releases a proven closed read owner while preserving the existing hold", async () => {
    const store = memoryPromotionStore();
    await store.put(key, { owner: readOwner, hold: "challenge" }, undefined);
    const closed = vi.fn(async () => true);
    expect(await reconcileClosedRedditOwner(store, closed)).toBe(readOwner);
    expect(closed).toHaveBeenCalledExactlyOnceWith(workflowId, runId);
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      owner: null,
      hold: "challenge",
    });
  });

  it("retains active reads and owners whose operation was not marked read-only", async () => {
    const readStore = memoryPromotionStore();
    await readStore.put(key, { owner: readOwner }, undefined);
    expect(
      await reconcileClosedRedditOwner(readStore, async () => false),
    ).toBeNull();
    expect(await readRedditPromotionAccount(readStore)).toMatchObject({
      owner: readOwner,
    });

    const writeStore = memoryPromotionStore();
    await writeStore.put(key, { owner: occurrenceId }, undefined);
    const closed = vi.fn(async () => true);
    expect(await reconcileClosedRedditOwner(writeStore, closed)).toBeNull();
    expect(closed).not.toHaveBeenCalled();
    expect(await readRedditPromotionAccount(writeStore)).toMatchObject({
      owner: occurrenceId,
    });
  });

  it("keeps a record changed while the closed execution is being checked", async () => {
    const store = memoryPromotionStore();
    await store.put(key, { owner: readOwner }, undefined);
    const released = await reconcileClosedRedditOwner(store, async () => {
      await recordRedditAccountFailure(store, { kind: "challenge" });
      return true;
    });
    expect(released).toBeNull();
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      owner: readOwner,
      hold: "challenge",
    });
  });

  it("stops an old read from completing if its ownership was reclaimed", async () => {
    const store = memoryPromotionStore();
    const started = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    const read = withRedditPromotionAccountRead(store, occurrenceId, () => {
      started.resolve(undefined);
      return finish.promise;
    });
    await started.promise;
    const stopped = expect(read).rejects.toThrow("ownership changed");
    await reconcileClosedRedditOwner(store, async () => true);
    await withRedditPromotionAccount(store, "new-publisher", async () => {
      finish.resolve(undefined);
      await stopped;
      expect(await readRedditPromotionAccount(store)).toMatchObject({
        owner: "new-publisher",
      });
    });
  });
});

describe("closed Reddit publishers", () => {
  const accountKey = "reddit-outreach/account.json";
  const targetId = "reddit-minecraftserver";
  const targetKey = `targets/${targetId}.json`;
  const workflowId = `storm-promotion/${targetId}`;
  const runId = "00000000-0000-4000-8000-000000000001";
  const owner = `${workflowId}/${runId}`;
  const at = "2026-01-01T12:00:00.000Z";
  const settled = {
    ...initialPromotionState(targetId, 1200),
    lastOccurrenceId: owner,
    blockedReason: "API project spend limit reached",
  };
  const locked = { ...settled, lock: { occurrenceId: owner, acquiredAt: at } };
  const pending: PromotionState = {
    ...locked,
    attempts: [
      {
        occurrenceId: owner,
        attemptedAt: at,
        settledAt: null,
        status: "uncertain",
        receiptUrl: null,
        evidenceKey: null,
        contentHash: "pending",
        beforeSubmission: [],
      },
    ],
  };
  const account = {
    owner,
    hold: "challenge",
    consecutiveRateLimits: 2,
    retryAt: "2026-01-01T12:30:00.000Z",
    lastFailureAt: at,
  };

  async function seed(target: PromotionState | undefined) {
    const store = memoryPromotionStore();
    await store.put(accountKey, account, undefined);
    if (target !== undefined) await store.put(targetKey, target, undefined);
    return store;
  }

  it("clears only a settled standalone owner's account claim", async () => {
    const store = await seed(settled);
    const closed = vi.fn(async () => true);
    const before = await store.read(targetKey, PromotionStateSchema);
    expect(await reconcileClosedRedditOwner(store, closed)).toBe(owner);
    expect(closed).toHaveBeenCalledExactlyOnceWith(workflowId, runId);
    expect(await readRedditPromotionAccount(store)).toEqual({
      ...account,
      owner: null,
    });
    expect(await store.read(targetKey, PromotionStateSchema)).toEqual(before);
    expect(await reconcileClosedRedditOwner(store, closed)).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
  });

  it.each([
    ["missing target", undefined],
    ["wrong target", { ...settled, targetId: "reddit-mcservers" }],
    ["different run", { ...settled, lastOccurrenceId: "other" }],
    [
      "different lock",
      { ...settled, lock: { occurrenceId: "other", acquiredAt: at } },
    ],
    ["unresolved submission", pending],
    ["unresolved submission without a lock", { ...pending, lock: null }],
  ] satisfies [string, PromotionState | undefined][])(
    "keeps a closed owner's claim with %s",
    async (_, target) => {
      const store = await seed(target);
      expect(
        await reconcileClosedRedditOwner(store, async () => true),
      ).toBeNull();
      expect(await readRedditPromotionAccount(store)).toEqual(account);
      const saved = await store.read(targetKey, PromotionStateSchema);
      expect(saved?.value).toEqual(target);
    },
  );

  it("does not reclaim a running writer or overwrite a newer account revision", async () => {
    const store = await seed(locked);
    expect(
      await reconcileClosedRedditOwner(store, async () => false),
    ).toBeNull();
    expect(await readRedditPromotionAccount(store)).toEqual(account);
    const replacement = { ...account, owner: "another-writer" };
    const released = await reconcileClosedRedditOwner(store, async () => {
      const current = await store.read(accountKey, RedditAccountStateSchema);
      await store.put(accountKey, replacement, current?.etag);
      return true;
    });
    expect(released).toBeNull();
    expect(await readRedditPromotionAccount(store)).toEqual(replacement);
    expect(await store.read(targetKey, PromotionStateSchema)).toMatchObject({
      value: locked,
    });
  });

  it("fences an abandoned standalone writer before allowing another account claim", async () => {
    const store = await seed(locked);
    expect(await reconcileClosedRedditOwner(store, async () => true)).toBe(
      owner,
    );
    const target = await store.read(targetKey, PromotionStateSchema);
    if (target === undefined) throw new Error("Missing target");
    expect(target.value).toEqual(settled);
    expect(() => assertPromotionOwnership(target.value, owner)).toThrow(
      "no longer owns",
    );
    expect(await readRedditPromotionAccount(store)).toEqual({
      ...account,
      owner: null,
    });
  });

  it("keeps both claims when a submit checkpoint wins the target update", async () => {
    const store = await seed(locked);
    const put = store.put;
    store.put = async (key, value, etag) => {
      if (key === targetKey) await put(key, pending, etag);
      return await put(key, value, etag);
    };
    expect(
      await reconcileClosedRedditOwner(store, async () => true),
    ).toBeNull();
    expect(await store.read(targetKey, PromotionStateSchema)).toMatchObject({
      value: pending,
    });
    expect(await readRedditPromotionAccount(store)).toEqual(account);
  });
});

describe("shared Reddit account availability", () => {
  it.each(["incomplete", "challenge"])(
    "keeps a signed-in %s composer local and admits the next subreddit and reply reader",
    async (problem) => {
      const store = memoryPromotionStore();
      const inspect = (community: string, broken: boolean) =>
        checkRedditAccountRead({
          targetId: `reddit-${community.toLowerCase()}`,
          url: `https://www.reddit.com/r/${community}/submit/`,
          options: {
            signal: new AbortController().signal,
            redditAccount: {
              failure: async (failure) => {
                await recordRedditAccountFailure(store, failure);
              },
              success: async () => {
                await recordRedditAccountSuccess(store);
              },
            },
          },
          evaluate: async () => ({
            oldReddit: false,
            loggedInUsername:
              broken && problem === "incomplete" ? null : "the_storm_mc",
            composerIdentityPending: broken && problem === "incomplete",
            challenge: broken && problem === "challenge",
            composerChallenge: broken && problem === "challenge",
            rateLimited: false,
            retryAfterSeconds: null,
          }),
        });
      await expect(
        withRedditPromotionAccount(store, "first", () =>
          inspect("mcservers", true),
        ),
      ).rejects.toMatchObject({
        kind: problem === "incomplete" ? "page" : "composer-challenge",
      });
      await withRedditPromotionAccount(store, "second", () =>
        inspect("MinecraftServers", false),
      );
      await expect(
        withRedditPromotionAccountRead(store, "outreach", async () => "ready"),
      ).resolves.toBe("ready");
      expect(await readRedditPromotionAccount(store)).toMatchObject({
        owner: null,
        hold: null,
        retryAt: null,
      });
    },
  );

  it("blocks the next job after a rate-limited browser read and honors its deadline", async () => {
    const store = memoryPromotionStore();
    const retryAt = new Date(Date.now() + 7_200_000).toISOString();
    const rateLimit = new RedditBrowserReadError(
      "rate-limit",
      "Reddit rate limited",
      retryAt,
    );
    await expect(
      withRedditPromotionAccount(store, "outreach", async () => {
        throw rateLimit;
      }),
    ).rejects.toBe(rateLimit);
    const bump = vi.fn(async () => "bumped");
    await expect(
      withRedditPromotionAccount(store, "bump", bump),
    ).rejects.toMatchObject({ kind: "rate-limit", retryAt });
    expect(bump).not.toHaveBeenCalled();
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      owner: null,
      retryAt,
      consecutiveRateLimits: 1,
    });
  });

  it("doubles undisclosed cooldowns and resets after an observed success", async () => {
    const store = memoryPromotionStore();
    const now = Date.parse("2026-11-20T12:00:00Z");
    const first = await recordRedditAccountFailure(
      store,
      { kind: "rate-limit" },
      now,
    );
    expect(first.retryAt).toBe("2026-11-20T12:30:00.000Z");
    const second = await recordRedditAccountFailure(
      store,
      { kind: "rate-limit" },
      now + 1_800_000,
    );
    expect(second.retryAt).toBe("2026-11-20T13:30:00.000Z");
    const during = await recordRedditAccountSuccess(store, now + 3_600_000);
    expect(during.consecutiveRateLimits).toBe(2);
    expect(
      await recordRedditAccountSuccess(store, now + 5_400_000),
    ).toMatchObject({ retryAt: null, consecutiveRateLimits: 0 });
  });

  it("keeps a challenge hold until operator verification succeeds", async () => {
    const store = memoryPromotionStore();
    await recordRedditAccountFailure(store, { kind: "challenge" });
    await recordRedditAccountSuccess(store);
    await expect(
      withRedditPromotionAccount(store, "bump", async () => "ran"),
    ).rejects.toMatchObject({ kind: "challenge" });
    const repair = {
      store,
      owner: "operator",
      reason: "Restored signed-in profile",
    };
    await expect(
      restoreRedditPromotionAccount({
        ...repair,
        verify: async () => {
          throw new RedditBrowserReadError("identity", "Logged out");
        },
      }),
    ).rejects.toThrow("Logged out");
    const account = await readRedditPromotionAccount(store);
    expect(account.hold).toBe("logged-out");
    await expect(
      restoreRedditPromotionAccount({
        ...repair,
        verify: () => Promise.resolve(),
      }),
    ).resolves.toMatchObject({ hold: null });
    await expect(
      withRedditPromotionAccount(store, "outreach", async () => "ready"),
    ).resolves.toBe("ready");
  });

  it("lets a scheduled signed-in read clear a cooled-down login hold", async () => {
    const store = memoryPromotionStore();
    const at = Date.parse("2026-12-03T04:00:00Z");
    await recordRedditAccountFailure(store, { kind: "logged-out" }, at);
    const verify = vi.fn(() => Promise.resolve());
    const recheck = (sinceFailure: number) =>
      recheckLoggedOutRedditAccount({
        store,
        owner: "scheduled-sweep",
        reason: "Verify the signed-in feed",
        verify,
        now: () => at + sinceFailure,
      });
    await recheck(5 * 60_000);
    expect(verify).not.toHaveBeenCalled();
    await recheck(30 * 60_000);
    expect(verify).toHaveBeenCalledOnce();
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      hold: null,
      owner: null,
    });
  });

  it("keeps a failed read on hold and accounts for the probe cooldown", async () => {
    const store = memoryPromotionStore();
    const at = Date.parse("2026-12-03T04:00:00Z");
    const verify = vi.fn(() =>
      Promise.reject(new Error("Browser unreachable")),
    );
    const recheck = (sinceFailure: number) =>
      recheckLoggedOutRedditAccount({
        store,
        owner: "scheduled-sweep",
        reason: "Verify the signed-in feed",
        verify,
        now: () => at + sinceFailure,
      });
    await recordRedditAccountFailure(store, { kind: "logged-out" }, at);
    await expect(recheck(30 * 60_000)).rejects.toThrow("Browser unreachable");
    await recheck(35 * 60_000);
    expect(verify).toHaveBeenCalledOnce();
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      hold: "logged-out",
      owner: null,
    });
    await recordRedditAccountFailure(
      store,
      { kind: "challenge" },
      at + 60 * 60_000,
    );
    await recheck(2 * 60 * 60_000);
    expect(verify).toHaveBeenCalledOnce();
    expect(await readRedditPromotionAccount(store)).toMatchObject({
      hold: "challenge",
    });
  });
});
