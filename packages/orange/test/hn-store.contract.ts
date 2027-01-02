/**
 * The `HnStore` contract, run on the in-memory twin in the `ci` tier
 * (`hn-store.memory.contract.test.ts`) and on PostgreSQL in the `extended`
 * tier (`hn-store.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[case]`, `[unique]`, `[txn]`,
 * `[order]`, `[time]`, `[page]`).
 */
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";
import { chronoContractCases } from "./hn-store.chrono-contract.ts";

type HnStoreContractCase = StoreContractCase<HnStore>;

const coreContractCases: readonly HnStoreContractCase[] = [
  {
    title:
      "[case] account login, username lookup, and user notes fold usernames case-insensitively",
    async run(h) {
      expect(await h.store.ping()).toBe(true);
      const acc = await h.store.upsertAccountLogin({
        hnUsername: "Alice",
        encryptedHnCookie: '{"v":1}',
        hnKarma: 500,
      });
      expect(acc.hnUsernameLower).toBe("alice");
      const byUsername = await h.store.findAccountByUsername("ALICE");
      expect(byUsername?.id).toBe(acc.id);
      const byId = await h.store.findAccountById(acc.id);
      expect(byId?.hnKarma).toBe(500);
      expect(await h.store.findAccountByUsername("nobody")).toBeNull();

      const relogin = await h.store.upsertAccountLogin({
        hnUsername: "aLiCe",
        encryptedHnCookie: '{"v":2}',
        hnKarma: null,
      });
      expect(relogin.id).toBe(acc.id);
      expect(relogin.hnKarma).toBe(500);
      expect(relogin.encryptedHnCookie).toBe('{"v":2}');

      await h.store.markHnSessionValid(acc.id, false);
      const afterInvalid = await h.store.findAccountById(acc.id);
      expect(afterInvalid?.hnSessionValid).toBe(false);
      await h.store.updateAccountCookie(acc.id, '{"v":3}', true);
      await h.store.markHnSynced(acc.id, 525);
      const synced = await h.store.findAccountById(acc.id);
      expect(synced?.hnSessionValid).toBe(true);
      expect(synced?.hnKarma).toBe(525);
      expect(synced?.hnSyncedAt).not.toBeNull();

      const prefs = await h.store.updatePreferences(acc.id, {
        colorMode: "dark",
        chronoFilter: "top10",
      });
      expect(prefs.colorMode).toBe("dark");
      expect(prefs.chronoFilter).toBe("top10");

      const note = await h.store.upsertUserNote(acc.id, {
        targetUsername: "Pg",
        note: "HN founder",
        tag: "founder",
        color: "AMBER",
        muted: false,
      });
      expect(note.targetUsername).toBe("Pg");
      const fetchedNote = await h.store.getUserNote(acc.id, "PG");
      expect(fetchedNote?.note).toBe("HN founder");

      const updated = await h.store.upsertUserNote(acc.id, {
        targetUsername: "PG",
        note: "Updated note",
        tag: null,
        color: "BLUE",
        muted: true,
      });
      expect(updated.note).toBe("Updated note");
      expect(updated.muted).toBe(true);
      expect(await h.store.listUserNotes(acc.id)).toHaveLength(1);
      expect(await h.store.deleteUserNote(acc.id, "pG")).toBe(true);
      expect(await h.store.deleteUserNote(acc.id, "pg")).toBe(false);
    },
  },
  {
    title:
      "[unique] sessions resolve by tokenHash, enforce tenant isolation on revoke, and support exceptSessionId deletion",
    async run(h) {
      const acc1 = await h.store.upsertAccountLogin({
        hnUsername: "alice",
        encryptedHnCookie: '{"v":1}',
        hnKarma: 10,
      });
      const acc2 = await h.store.upsertAccountLogin({
        hnUsername: "bob",
        encryptedHnCookie: '{"v":1}',
        hnKarma: 20,
      });

      const future = new Date(Date.now() + 3_600_000);
      const s1 = await h.store.createSession({
        accountId: acc1.id,
        tokenHash: "tok-1",
        userAgent: "UA/1",
        expiresAt: future,
      });
      const s2 = await h.store.createSession({
        accountId: acc1.id,
        tokenHash: "tok-2",
        userAgent: "UA/2",
        expiresAt: future,
      });
      const sBob = await h.store.createSession({
        accountId: acc2.id,
        tokenHash: "tok-bob",
        userAgent: "UA/Bob",
        expiresAt: future,
      });

      const found = await h.store.findSessionByTokenHash("tok-1");
      expect(found?.session.id).toBe(s1.id);
      expect(found?.account.id).toBe(acc1.id);
      expect(await h.store.findSessionByTokenHash("missing")).toBeNull();

      expect(await h.store.revokeSession(acc1.id, sBob.id)).toBe(false);
      expect(await h.store.findSessionByTokenHash("tok-bob")).not.toBeNull();

      const extended = new Date(Date.now() + 7_200_000);
      await h.store.touchSession(s1.id, extended);
      const touched = await h.store.findSessionByTokenHash("tok-1");
      expect(touched?.session.expiresAt.getTime()).toBe(extended.getTime());

      const sessions = await h.store.listSessions(acc1.id, s1.id);
      expect(sessions).toHaveLength(2);
      expect(sessions.find((s) => s.id === s1.id)?.current).toBe(true);

      await h.store.deleteAccountSessions(acc1.id, s1.id);
      expect(await h.store.findSessionByTokenHash("tok-2")).toBeNull();
      expect(await h.store.findSessionByTokenHash("tok-1")).not.toBeNull();

      await h.store.deleteSession(s1.id);
      expect(await h.store.findSessionByTokenHash("tok-1")).toBeNull();
      expect(s2.id).not.toBe(s1.id);
    },
  },
  {
    title:
      "[txn] story visits, saved/upvoted/hidden items, and getViewerOverlay stay consistent across merges",
    async run(h) {
      const acc = await h.store.upsertAccountLogin({
        hnUsername: "reader",
        encryptedHnCookie: '{"v":1}',
        hnKarma: 42,
      });

      const v1 = await h.store.upsertStoryVisit(acc.id, 1001, 12, 5000);
      expect(v1.visitedCount).toBe(1);
      expect(v1.lastCommentCount).toBe(12);
      expect(v1.maxSeenCommentId).toBe(5000);

      const v2 = await h.store.upsertStoryVisit(acc.id, 1001, 20, 4000);
      expect(v2.visitedCount).toBe(2);
      expect(v2.lastCommentCount).toBe(20);
      expect(v2.maxSeenCommentId).toBe(5000);
      const fetchedVisit = await h.store.getStoryVisit(acc.id, 1001);
      expect(fetchedVisit?.visitedCount).toBe(2);

      await h.store.setSavedItem(acc.id, {
        itemId: 1001,
        kind: "BOOKMARK",
        saved: true,
        titleSnapshot: "Show HN",
        urlSnapshot: "https://example.com",
        authorSnapshot: "alice",
      });
      await h.store.mergeSyncedFavorites(acc.id, [1002]);
      await h.store.describeSavedItems(acc.id, [
        {
          id: 1002,
          title: "Described Favorite",
          url: "https://fav.example",
          by: "bob",
          excerpt: null,
          storyId: null,
        },
      ]);

      const bookmarks = await h.store.listSavedItems(acc.id, "BOOKMARK");
      expect(bookmarks.map((b) => b.itemId)).toEqual([1001]);
      const favorites = await h.store.listSavedItems(acc.id, "HN_FAVORITE");
      expect(favorites.map((f) => f.titleSnapshot)).toEqual([
        "Described Favorite",
      ]);

      await h.store.setUpvotedItem(acc.id, 1001, true);
      await h.store.mergeSyncedUpvotes(acc.id, [1001, 1003]);
      expect(
        [...(await h.store.listUpvotedItemIds(acc.id))].toSorted(
          (a, b) => a - b,
        ),
      ).toEqual([1001, 1003]);

      await h.store.setHiddenItem(acc.id, 1004, true, false);
      await h.store.mergeSyncedHidden(acc.id, [1005]);
      expect(
        [...(await h.store.listHiddenItemIds(acc.id))].toSorted(
          (a, b) => a - b,
        ),
      ).toEqual([1004, 1005]);

      await h.store.upsertUserNote(acc.id, {
        targetUsername: "Alice",
        note: "Author",
        tag: null,
        color: "GREEN",
        muted: false,
      });
      const filter = await h.store.addMuteFilter(
        acc.id,
        "DOMAIN",
        "spam.example",
      );

      const overlay = await h.store.getViewerOverlay(
        acc.id,
        [1001, 1002, 1004],
        ["ALICE"],
      );
      expect(overlay.bookmarkedIds.has(1001)).toBe(true);
      expect(overlay.favoritedIds.has(1002)).toBe(true);
      expect(overlay.upvotedIds.has(1001)).toBe(true);
      expect(overlay.hiddenIds.has(1004)).toBe(true);
      expect(overlay.visitsByItemId.get(1001)?.visitedCount).toBe(2);
      expect(overlay.notesByUsernameLower.get("alice")?.note).toBe("Author");
      expect(overlay.muteFilters.map((f) => f.id)).toEqual([filter.id]);
    },
  },
];

const contractCases: readonly HnStoreContractCase[] = [
  ...coreContractCases,
  ...chronoContractCases,
];

export function describeHnStoreContract(
  label: string,
  make: () => Promise<StoreHarness<HnStore>>,
): void {
  describe(`HnStore contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
