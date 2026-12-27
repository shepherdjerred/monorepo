import { expect, test } from "vitest";
import type { FeedHealthItem } from "@shepherdjerred/feeds/shared/contract.ts";
import {
  draftFromFeed,
  emptyUserFeedDraft,
  entryHostname,
  feedHealthStatus,
  formatAutoReadBadge,
  parseFeedIdParam,
  routeHref,
  routePath,
  toCreateUserFeedBody,
  toUpdateUserFeedBody,
  userFeedSchema,
} from "./model.ts";
import { pageDocumentTitle } from "./palette.ts";

test("validates positive integer feed ID route params", () => {
  expect(parseFeedIdParam("1")).toBe(1);
  expect(parseFeedIdParam("42")).toBe(42);
  expect(parseFeedIdParam("0")).toBeUndefined();
  expect(parseFeedIdParam("-5")).toBeUndefined();
  expect(parseFeedIdParam("not-a-number")).toBeUndefined();
  expect(parseFeedIdParam("12abc")).toBeUndefined();
});

test("builds route paths and preserves ?q= and ?view=all query parameters", () => {
  expect(routePath({ kind: "entries", view: "unread" })).toBe("/");
  expect(
    routePath({
      kind: "entries",
      view: "unread",
      category: "Repo Stack",
    }),
  ).toBe("/category/Repo%20Stack");
  expect(routePath({ kind: "entries", view: "all", feedId: 9 })).toBe(
    "/feed/9",
  );
  expect(routePath({ kind: "feeds" })).toBe("/feeds");

  expect(
    routeHref(
      { kind: "entries", view: "all", category: "Repo Stack" },
      "release",
    ),
  ).toBe("/category/Repo%20Stack?view=all&q=release");
});

test("formats dynamic document titles across all routes", () => {
  expect(pageDocumentTitle({ kind: "entries", view: "unread" })).toBe(
    "Unread · Feeds",
  );
  expect(pageDocumentTitle({ kind: "entries", view: "all" })).toBe(
    "All · Feeds",
  );
  expect(pageDocumentTitle({ kind: "entries", view: "starred" })).toBe(
    "Starred · Feeds",
  );
  expect(pageDocumentTitle({ kind: "entries", view: "auto-read" })).toBe(
    "Auto-read · Feeds",
  );
  expect(pageDocumentTitle({ kind: "feeds" })).toBe("Feeds & Health · Feeds");
  expect(
    pageDocumentTitle({
      kind: "entries",
      view: "unread",
      category: "Engineering & Infra",
    }),
  ).toBe("Engineering & Infra · Feeds");
  expect(
    pageDocumentTitle({ kind: "entries", view: "all", feedId: 10 }, [
      { id: 10, title: "Bun Blog" },
    ]),
  ).toBe("Bun Blog · Feeds");
  expect(pageDocumentTitle({ kind: "entries", view: "all", feedId: 99 })).toBe(
    "Feed #99 · Feeds",
  );
  expect(pageDocumentTitle(undefined)).toBe("Not found · Feeds");
});

test("computes feed health status severity and hostnames", () => {
  expect(
    feedHealthStatus({
      lastStatus: 200,
      consecutiveFailures: 0,
      lastPolledAt: 1000,
    }),
  ).toEqual({ severity: "ok", label: "OK" });
  expect(
    feedHealthStatus({
      lastStatus: 304,
      consecutiveFailures: 0,
      lastPolledAt: 1000,
    }),
  ).toEqual({ severity: "ok", label: "OK" });
  expect(
    feedHealthStatus({
      lastStatus: 502,
      consecutiveFailures: 1,
      lastPolledAt: 1000,
    }),
  ).toEqual({ severity: "warning", label: "Warning" });
  expect(
    feedHealthStatus({
      lastStatus: 500,
      consecutiveFailures: 4,
      lastPolledAt: 1000,
    }),
  ).toEqual({ severity: "error", label: "Critical" });
  expect(
    feedHealthStatus({
      lastStatus: null,
      consecutiveFailures: 0,
      lastPolledAt: null,
    }),
  ).toEqual({ severity: "unknown", label: "Pending" });

  expect(entryHostname("https://www.lwn.net/Articles/999/")).toBe("lwn.net");
  expect(entryHostname("not a url")).toBe("");

  expect(
    formatAutoReadBadge({
      field: "title",
      pattern: "^ai@",
      flags: "i",
      negate: true,
    }),
  ).toBe("!~ /^ai@/i");
  expect(
    formatAutoReadBadge({
      field: "url",
      pattern: "/case-studies/",
      flags: "i",
    }),
  ).toBe("url ~ //case-studies//i");
  expect(
    formatAutoReadBadge([
      { field: "category", pattern: "^Startup$", flags: "i" },
      { field: "url", pattern: "/business/", flags: "i" },
      { field: "title", pattern: "webinar", flags: "i" },
    ]),
  ).toBe("3 rules (category, url, title)");
});

test("validates user feed drafts and keeps stored private URLs out of edit drafts", () => {
  const privateFeed: FeedHealthItem = {
    id: 7,
    title: "LWN.net",
    category: "Subscribed",
    source: "user",
    hidden: false,
    displayUrl: "https://lwn.net/headlines/newrss?[REDACTED]",
    htmlUrl: "https://lwn.net",
    description: null,
    autoRead: { field: "title", pattern: "Security", flags: "i" },
    etag: null,
    lastModified: null,
    lastPolledAt: 1_795_576_000,
    lastSuccessAt: 1_795_576_000,
    lastStatus: 200,
    lastError: null,
    consecutiveFailures: 0,
    nextPollAfter: null,
    unreadCount: 4,
  };

  const editDraft = draftFromFeed(privateFeed);
  expect(editDraft.url).toBe("");
  expect(userFeedSchema("edit").safeParse(editDraft).success).toBe(true);

  const updateWithoutUrl = toUpdateUserFeedBody(editDraft);
  expect(updateWithoutUrl).toEqual({
    title: "LWN.net",
    category: "Subscribed",
    htmlUrl: "https://lwn.net",
    hidden: false,
  });
  expect("url" in updateWithoutUrl).toBe(false);
  expect("autoRead" in updateWithoutUrl).toBe(false);

  const editedRuleUpdate = toUpdateUserFeedBody({
    ...editDraft,
    autoReadPattern: "Kernel",
  });
  expect(editedRuleUpdate.autoRead).toEqual({
    field: "title",
    pattern: "Kernel",
    flags: "i",
  });

  const multiRuleFeed: FeedHealthItem = {
    ...privateFeed,
    autoRead: [
      { field: "category", pattern: "^Webinar$", flags: "i" },
      { field: "url", pattern: "/ads/", flags: "i" },
    ],
  };
  const multiRuleDraft = draftFromFeed(multiRuleFeed);
  const titleOnlyUpdate = toUpdateUserFeedBody({
    ...multiRuleDraft,
    title: "LWN Renamed",
  });
  expect("autoRead" in titleOnlyUpdate).toBe(false);

  const invalidCreate = {
    ...emptyUserFeedDraft(),
    url: "ftp://bad.example.com",
    category: "   ",
    autoReadPattern: "[unclosed",
  };
  const invalid = userFeedSchema("create").safeParse(invalidCreate);
  expect(invalid.success).toBe(false);
  expect(
    invalid.error?.issues.map((issue) => [issue.path[0], issue.message]),
  ).toEqual([
    ["url", "Enter a valid http:// or https:// URL."],
    ["category", "Enter a category name."],
    ["autoReadPattern", "Enter a valid regular expression pattern."],
  ]);
  expect(
    userFeedSchema("create").safeParse(emptyUserFeedDraft()).error?.issues[0]
      ?.message,
  ).toBe("Enter an http:// or https:// feed URL.");
  expect(
    userFeedSchema("edit").safeParse({ ...editDraft, title: " " }).error
      ?.issues[0]?.message,
  ).toBe("Enter a feed title.");

  const validCreate = {
    ...emptyUserFeedDraft(),
    url: "https://example.com/atom.xml",
    title: "Example Blog",
    category: "Subscribed",
  };
  expect(userFeedSchema("create").safeParse(validCreate).success).toBe(true);
  expect(toCreateUserFeedBody(validCreate)).toEqual({
    url: "https://example.com/atom.xml",
    title: "Example Blog",
    category: "Subscribed",
    hidden: false,
    autoRead: null,
  });
});
