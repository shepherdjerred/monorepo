import { runInNewContext } from "node:vm";
import { followCreatedRedditPost } from "#activities/promotion/access/browser-controls.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { describe, expect, it, vi } from "vitest";
import {
  assertRedditBrowserAccess,
  readRedditCommentReceipt,
  readRedditFeedPage,
  readRedditRules,
  readRedditThreadSnapshot,
  RedditBrowserReadError,
  validateRedditFeedPageUrl,
  type RedditPageReader,
} from "./browser-reader.ts";
import {
  mcserversModernBrowserAccessScript,
  redditCreatedPostUrl,
  redditBrowserAccessScript,
  redditCommentReceiptScript,
  redditFeedPageScript,
  redditRulesScript,
  redditThreadScript,
} from "./browser-scripts.ts";
import {
  checkRedditAccountRead,
  RedditBrowserAccount,
  reportRedditBrowserFailure,
} from "#activities/promotion/access/reddit-account.ts";

function read(
  url: string,
  {
    signedIn = true,
    authorId = "t2_2oycbt47sw",
    widget = "absent",
    missingDrafts = false,
    accountId = "t2_2oycbt47sw",
    missingFlair = false,
    posterUsername = "the_storm_mc",
    script = mcserversModernBrowserAccessScript,
    title = "Reddit fixture",
    bodyText = "",
    status = 200,
  } = {},
) {
  const ownAccount = { "logged-in-user-id": accountId };
  return runInNewContext(script, {
    location: new URL(url),
    performance: { getEntriesByType: () => [{ responseStatus: status }] },
    getComputedStyle: () => ({ display: "inline", visibility: widget }),
    document: {
      title,
      body: { innerText: bodyText },
      querySelectorAll: (selector: string) =>
        widget !== "absent" && selector.startsWith(".g-recaptcha")
          ? [{ getBoundingClientRect: () => ({ width: 256, height: 60 }) }]
          : [],
      querySelector: (selector: string) => {
        let attrs: Record<string, string> | undefined;
        if (signedIn && selector.startsWith("shreddit-app")) attrs = ownAccount;
        if (
          !missingDrafts &&
          /\/submit\/?$/i.test(new URL(url).pathname) &&
          selector.startsWith("drafts-modal")
        )
          attrs = { "prefixed-name": "u/the_storm_mc" };
        if (
          !missingFlair &&
          /\/submit\/?$/i.test(new URL(url).pathname) &&
          selector.startsWith("community-author-flair")
        )
          attrs = { username: posterUsername };
        if (
          url.includes("/comments/abc123/") &&
          selector.startsWith('shreddit-post[id="t3_abc123"]')
        )
          attrs = { "author-id": authorId, author: "the_storm_mc" };
        return attrs === undefined
          ? null
          : { getAttribute: (key: string) => attrs?.[key] ?? null };
      },
    },
  }) as unknown;
}

describe("Reddit server errors", () => {
  const feed = "https://old.reddit.com/r/MinecraftServers/new/";
  const failure = (status: number, title = "") => {
    try {
      assertRedditBrowserAccess(
        read(feed, { script: redditBrowserAccessScript, status, title }),
        "the_storm_mc",
      );
    } catch (error) {
      return error;
    }
    throw new Error("Expected the page to be refused");
  };
  it("treats a gateway error without an account header as a page failure", () => {
    expect(failure(504)).toMatchObject({ kind: "page" });
  });
  it("still reports a sign-out, a rate limit, and a challenge", () => {
    expect(failure(200)).toMatchObject({
      kind: "identity",
      signal: "logged-out",
    });
    expect(failure(429)).toMatchObject({ kind: "rate-limit" });
    expect(failure(503, "Just a moment")).toMatchObject({ kind: "challenge" });
  });
});

describe("scoped modern Reddit access", () => {
  const composer = "https://www.reddit.com/r/mcservers/submit/";
  const post = "https://www.reddit.com/r/mcservers/comments/abc123/storm/";
  it("requires both the Storm account ID and drafts owner when any standalone composer omits author flair", () => {
    const account = { accountId: "t2_2oycbt47sw", missingFlair: true };
    for (const community of [
      "mcservers",
      "MinecraftServer",
      "MinecraftServerFinder",
      "MinecraftServers",
      "MinecraftSMPs",
      "Minecraft_Realms",
      "smp",
    ]) {
      const targetComposer = `https://www.reddit.com/r/${community}/submit/`;
      expect(read(targetComposer, account)).toMatchObject({
        loggedInUsername: "the_storm_mc",
        composerIdentityPending: false,
      });
    }
    const finder = "https://www.reddit.com/r/MinecraftServerFinder/submit/";
    for (const observation of [
      read(finder, { ...account, signedIn: false }),
      read(finder, { ...account, accountId: "t2_other" }),
      read(finder, { ...account, missingDrafts: true }),
      read(finder, {
        ...account,
        missingFlair: false,
        posterUsername: "other",
      }),
      read(composer, { ...account, accountId: "t2_other" }),
    ])
      expect(observation).toMatchObject({ loggedInUsername: null });
  });
  it("requires independent session identity for the composer and own exact post", () => {
    for (const page of [composer, post]) {
      expect(read(page)).toMatchObject({
        oldReddit: false,
        loggedInUsername: "the_storm_mc",
      });
      expect(read(page, { signedIn: false })).toMatchObject({
        loggedInUsername: null,
      });
    }
    expect(read(post, { authorId: "t2_other" })).toMatchObject({
      loggedInUsername: null,
    });
  });

  it.each([
    ["reddit-mcservers", "mcservers"],
    ["reddit-minecraftserver", "MinecraftServer"],
    ["reddit-minecraftserverfinder", "MinecraftServerFinder"],
    ["reddit-minecraftservers", "MinecraftServers"],
    ["reddit-minecraftsmps", "MinecraftSMPs"],
    ["reddit-minecraft-realms", "Minecraft_Realms"],
    ["reddit-smp", "smp"],
  ])("scopes modern composer and own receipt to %s", async (targetId, name) => {
    const options = {
      signal: new AbortController().signal,
      redditAccount: {
        success: vi.fn(),
        failure: vi.fn(),
        stopComposer: vi.fn(),
      },
    };
    for (const path of ["submit/", "submit", "comments/abc123/storm/"]) {
      const url = `https://www.reddit.com/r/${name}/${path}`;
      const evaluate = vi.fn(async () => read(url));
      await checkRedditAccountRead({
        options,
        targetId,
        url,
        evaluate,
      });
      expect(evaluate).toHaveBeenLastCalledWith(
        mcserversModernBrowserAccessScript,
      );
    }
    const lowerUrl = `https://www.reddit.com/r/${name.toLowerCase()}/submit`;
    const evaluateLower = vi.fn(async () => read(lowerUrl));
    await checkRedditAccountRead({
      options,
      targetId,
      url: lowerUrl,
      evaluate: evaluateLower,
    });
    expect(evaluateLower).toHaveBeenLastCalledWith(
      mcserversModernBrowserAccessScript,
    );
    const foreign = "https://www.reddit.com/r/OtherCommunity/submit/";
    const evaluate = vi.fn(async () => read(foreign));
    await expect(
      checkRedditAccountRead({
        options,
        targetId,
        url: foreign,
        evaluate,
      }),
    ).rejects.toThrow("Use Old Reddit");
    expect(evaluate).toHaveBeenLastCalledWith(redditBrowserAccessScript);
  });

  it("preserves composer verification and does not enable modern reads for outreach", async () => {
    const options = {
      signal: new AbortController().signal,
      redditAccount: {
        success: vi.fn(),
        failure: vi.fn(),
        stopComposer: vi.fn(),
      },
    };
    const evaluate = vi.fn(async () => read(composer, { widget: "visible" }));
    await expect(
      checkRedditAccountRead({
        options,
        targetId: "reddit-mcservers",
        url: composer,
        evaluate,
      }),
    ).rejects.toThrow("verification to submit in this composer");
    expect(options.redditAccount.stopComposer).toHaveBeenCalledOnce();
    expect(evaluate).toHaveBeenLastCalledWith(
      mcserversModernBrowserAccessScript,
    );
    evaluate.mockResolvedValueOnce(read(composer));
    await expect(
      checkRedditAccountRead({
        options,
        targetId: "reddit-outreach-abc123",
        url: composer,
        evaluate,
      }),
    ).rejects.toThrow("Use Old Reddit");
    expect(evaluate).toHaveBeenLastCalledWith(redditBrowserAccessScript);
    expect(options.redditAccount.success).not.toHaveBeenCalled();
  });

  it("allows the signed-in composer when its reCAPTCHA iframe is hidden", async () => {
    const options = {
      signal: new AbortController().signal,
      redditAccount: {
        success: vi.fn(),
        failure: vi.fn(),
        stopComposer: vi.fn(),
      },
    };
    await checkRedditAccountRead({
      options,
      targetId: "reddit-mcservers",
      url: composer,
      evaluate: async () => read(composer, { widget: "hidden" }),
    });
    expect(options.redditAccount.success).toHaveBeenCalledOnce();
    expect(options.redditAccount.stopComposer).not.toHaveBeenCalled();
  });
});

describe("modern Reddit non-composer fallback", () => {
  const composer = "https://www.reddit.com/r/mcservers/submit/";

  it("never raises an account-wide challenge from a hidden or non-interstitial widget on www.reddit.com", async () => {
    const options = {
      signal: new AbortController().signal,
      redditAccount: {
        success: vi.fn(),
        failure: vi.fn(),
        stopComposer: vi.fn(),
      },
    };
    const modernFeed = "https://www.reddit.com/r/MinecraftServer/";
    const hiddenProbe = read(modernFeed, {
      widget: "hidden",
      script: redditBrowserAccessScript,
    });
    expect(hiddenProbe).toMatchObject({
      oldReddit: false,
      siteChallenge: false,
      widgetChallenge: false,
      challenge: false,
    });
    await expect(
      checkRedditAccountRead({
        options,
        targetId: "reddit-minecraftserver",
        url: modernFeed,
        evaluate: async () => hiddenProbe,
      }),
    ).rejects.toMatchObject({ kind: "page" });
    await expect(
      checkRedditAccountRead({
        options,
        targetId: "reddit-minecraftserver",
        url: modernFeed,
        evaluate: async () =>
          read(modernFeed, {
            widget: "visible",
            script: redditBrowserAccessScript,
          }),
      }),
    ).rejects.toMatchObject({ kind: "page" });
    expect(options.redditAccount.failure).not.toHaveBeenCalled();

    const blockedProbe = read(modernFeed, {
      widget: "hidden",
      script: redditBrowserAccessScript,
      title: "Blocked by network security",
      bodyText: "You have been blocked by network security.",
    });
    await expect(
      checkRedditAccountRead({
        options,
        targetId: "reddit-minecraftserver",
        url: modernFeed,
        evaluate: async () => blockedProbe,
      }),
    ).rejects.toMatchObject({ kind: "challenge", signal: "site-challenge" });
    expect(options.redditAccount.failure).toHaveBeenCalledOnce();
  });

  it.each([
    {
      observation: read(composer, { missingDrafts: true }),
      kind: "page",
      accountFailure: false,
    },
    {
      observation: read(composer, { posterUsername: "other" }),
      kind: "identity",
      accountFailure: true,
    },
    {
      observation: read(composer, { signedIn: false }),
      kind: "identity",
      accountFailure: true,
    },
  ])(
    "keeps incomplete identity local but enforces $kind",
    async ({ observation, kind, accountFailure }) => {
      const options = {
        signal: new AbortController().signal,
        redditAccount: {
          success: vi.fn(),
          failure: vi.fn(),
          stopComposer: vi.fn(),
        },
      };
      await expect(
        checkRedditAccountRead({
          options,
          targetId: "reddit-mcservers",
          url: composer,
          evaluate: async () => observation,
        }),
      ).rejects.toMatchObject({ kind });
      expect(options.redditAccount.failure).toHaveBeenCalledTimes(
        accountFailure ? 1 : 0,
      );
      expect(options.redditAccount.success).not.toHaveBeenCalled();
    },
  );
});

describe("created Reddit receipt routing", () => {
  it.each([
    ["reddit-mcservers", "mcservers"],
    ["reddit-minecraftserver", "MinecraftServer"],
    ["reddit-minecraftservers", "MinecraftServers"],
    ["reddit-minecraftserverfinder", "MinecraftServerFinder"],
    ["reddit-minecraftsmps", "MinecraftSMPs"],
    ["reddit-minecraft-realms", "Minecraft_Realms"],
    ["reddit-smp", "smp"],
  ])("follows only %s's exact newly created post", async (targetId, name) => {
    const open = vi.fn(async () => null);
    await followCreatedRedditPost(
      promotionTarget(targetId),
      `https://www.reddit.com/r/${name}/?created=t3_abc123`,
      open,
    );
    expect(open).toHaveBeenCalledExactlyOnceWith(
      `https://www.reddit.com/r/${name}/comments/abc123/`,
    );
    open.mockClear();
    await followCreatedRedditPost(
      { ...promotionTarget(targetId), action: "reply" },
      `https://www.reddit.com/r/${name}/?created=t3_abc123`,
      open,
    );
    expect(open).not.toHaveBeenCalled();
    expect(
      redditCreatedPostUrl(
        targetId,
        `https://www.reddit.com/r/${name}/?created=t3_abc123`,
      ),
    ).toBe(`https://www.reddit.com/r/${name}/comments/abc123/`);
    expect(
      redditCreatedPostUrl(
        targetId,
        "https://www.reddit.com/r/Other/?created=t3_abc123",
      ),
    ).toBeUndefined();
    expect(
      redditCreatedPostUrl(
        targetId,
        `https://www.reddit.com/r/${name}/?created=abc123`,
      ),
    ).toBeUndefined();
    expect(
      redditCreatedPostUrl(targetId, `https://www.reddit.com/r/${name}/`),
    ).toBeUndefined();
    expect(
      redditCreatedPostUrl(
        "reddit-outreach-abc123",
        `https://www.reddit.com/r/${name}/?created=t3_abc123`,
      ),
    ).toBeUndefined();
  });
});

const community = "MinecraftServer";
const feedUrl = `https://old.reddit.com/r/${community}/new/`;
const access: {
  loggedInUsername: string | null;
  challenge: boolean;
  rateLimited: boolean;
  retryAfterSeconds: number | null;
  cursorExpired: boolean;
} = {
  loggedInUsername: "the_storm_mc",
  challenge: false,
  rateLimited: false,
  retryAfterSeconds: null,
  cursorExpired: false,
};
const post = {
  id: "abc123",
  subreddit: community,
  url: `https://www.reddit.com/r/${community}/comments/abc123/looking_for_an_smp/`,
  author: "reader",
  title: "Looking for a small SMP",
  createdAt: "2026-11-20T17:00:00Z",
  flair: "Joining",
  sticky: false,
  removed: false,
  locked: false,
  archived: false,
  over18: false,
};

it("reads loaded comment text and parent IDs from the scanned thread", async () => {
  const url = "https://old.reddit.com/r/MinecraftServer/comments/abc123/";
  const fullname = "t1_first";
  const timestamp = "2026-11-20T17:15:00.000Z";
  const createComment = (
    id: string,
    author: string,
    body: string,
    parentId: string | null,
  ) => ({
    getAttribute: (name: string) =>
      name === "data-fullname" ? id : name === "data-author" ? author : null,
    parentElement: {
      closest: () =>
        parentId === null ? null : { getAttribute: () => parentId },
    },
    querySelector: (selector: string) =>
      selector === ":scope > .entry"
        ? {
            querySelector: (entrySelector: string) =>
              entrySelector.includes("time")
                ? { getAttribute: () => timestamp }
                : { textContent: body },
          }
        : null,
  });
  const comments = [
    createComment(fullname, "other", "First reply", null),
    createComment("t1_nested", "the_storm_mc", "Nested reply", fullname),
  ];
  const observedPost = {
    getAttribute: (name: string) =>
      name === "data-subreddit" ? community : "seeker",
    classList: { contains: () => false },
    querySelector: (selector: string) => {
      if (selector === ".usertext-body .md")
        return { textContent: "Looking for builders." };
      if (selector === "a.title") return { textContent: post.title };
      return selector.includes("time")
        ? { getAttribute: () => post.createdAt }
        : null;
    },
  };
  const document = {
    querySelector: (selector: string) => {
      if (selector.startsWith("#siteTable")) return observedPost;
      if (selector.startsWith(".commentarea .morecomments")) return {};
      return selector.includes(".user a")
        ? { textContent: "the_storm_mc" }
        : null;
    },
    querySelectorAll: () => comments,
  };
  const events: string[] = [];
  const result = await readRedditThreadSnapshot(
    {
      currentUrl: async () => url,
      snapshot: async ({ selector }) => {
        events.push(selector);
        return { url, text: "", publishedAt: null };
      },
      evaluate: async (script) => {
        expect(script).toEqual(redditThreadScript("the_storm_mc", true));
        events.push("evaluate");
        return runInNewContext(script, { document, location: new URL(url) });
      },
    },
    { account: "the_storm_mc" },
  );
  expect(events).toEqual(["#siteTable", ".commentarea", "evaluate"]);
  expect(result.post).toMatchObject({
    id: "abc123",
    body: "Looking for builders.",
    commentsComplete: false,
    ownReplyIds: ["nested"],
  });
  expect(result.comments).toEqual([
    {
      id: "first",
      parentId: "t3_abc123",
      body: "First reply",
      createdAt: timestamp,
      isStormReply: false,
    },
    {
      id: "nested",
      parentId: fullname,
      body: "Nested reply",
      createdAt: timestamp,
      isStormReply: true,
    },
  ]);
});

it("scans the exact public comment body before reading modern receipt metadata", async () => {
  const url =
    "https://www.reddit.com/r/MinecraftServer/comments/abc123/comment/xyz789/";
  const comment = {
    id: "xyz789",
    author: "the_storm_mc",
    body: "Our server supports Java and Bedrock.",
    parentId: "t3_abc123",
    createdAt: "2026-11-20T17:15:00Z",
  };
  const events: string[] = [];
  const reader: RedditPageReader = {
    currentUrl: async () => url,
    snapshot: async ({ selector }) => {
      events.push(selector);
      return { url, text: "", publishedAt: null };
    },
    evaluate: async () => {
      events.push("read metadata");
      return comment;
    },
  };
  await expect(readRedditCommentReceipt(reader)).resolves.toMatchObject({
    url,
    text: comment.body,
    redditComment: comment,
    publishedAt: comment.createdAt,
  });
  expect(events).toEqual([
    'shreddit-comment[thingid="t1_xyz789"] [slot="comment"]',
    "read metadata",
  ]);
});

it("reads a wrapped comment body and normalizes Reddit's timestamp", () => {
  const attributes: Record<string, string> = {
    author: "the_storm_mc",
    created: "2026-11-20T17:15:00.000000+0000",
    depth: "0",
    postid: "t3_abc123",
  };
  const comment = {
    getAttribute: (name: string) => attributes[name] ?? null,
    querySelector: () => ({
      innerText: "Our server supports Java and Bedrock.",
      closest: () => comment,
      getClientRects: () => [1],
    }),
  };
  expect(
    runInNewContext(redditCommentReceiptScript, {
      location: {
        hostname: "www.reddit.com",
        pathname: "/r/MinecraftServer/comments/abc123/comment/xyz789/",
      },
      document: { querySelector: () => comment },
    }),
  ).toEqual({
    id: "xyz789",
    author: "the_storm_mc",
    body: "Our server supports Java and Bedrock.",
    parentId: "t3_abc123",
    createdAt: "2026-11-20T17:15:00.000Z",
  });
});

function fixture(
  options: {
    url?: string;
    page?: { posts: (typeof post)[]; next: string | null };
    access?: typeof access;
    blockedSelector?: string;
  } = {},
) {
  const events: string[] = [];
  const browser: RedditPageReader = {
    currentUrl: async () => options.url ?? feedUrl,
    snapshot: async (scope) => {
      events.push(`scan:${scope.selector}`);
      if (scope.selector === options.blockedSelector)
        throw new Error("IDPI content scan blocked");
      return {
        url: options.url ?? feedUrl,
        text: "UNTRUSTED CONTENT",
        publishedAt: null,
      };
    },
    evaluate: async (script) => {
      if (script === redditBrowserAccessScript) {
        events.push("read:access");
        return options.access ?? access;
      }
      if (script === redditFeedPageScript(100)) {
        events.push("read:feed");
        return (
          options.page ?? {
            posts: [post],
            next: `${feedUrl}?count=25&after=t3_abc123`,
          }
        );
      }
      if (script === redditRulesScript) {
        events.push("read:rules");
        return "Relevant replies from server owners are welcome. No unsolicited DMs.";
      }
      throw new Error("Unexpected script");
    },
  };
  return { browser, events };
}

describe("scoped browser Reddit feed ingestion", () => {
  it("scans account context and the feed before extracting typed post metadata and Next", async () => {
    const { browser, events } = fixture();
    const page = await readRedditFeedPage(browser, {
      subreddit: community,
      limit: 100,
      account: "THE_STORM_MC",
    });
    expect(page).toEqual({
      posts: [
        {
          ...post,
          url: `https://www.reddit.com/r/${community}/comments/abc123/`,
        },
      ],
      next: `${feedUrl}?count=25&after=t3_abc123`,
    });
    expect(events).toEqual([
      "scan:body",
      "read:access",
      "scan:#siteTable",
      "read:feed",
    ]);
  });

  it.each(["body", "#siteTable"])(
    "does not extract data from a blocked %s scan",
    async (blockedSelector) => {
      const { browser, events } = fixture({ blockedSelector });
      await expect(
        readRedditFeedPage(browser, {
          subreddit: community,
          limit: 100,
          account: "the_storm_mc",
        }),
      ).rejects.toThrow("IDPI content scan blocked");
      expect(events).not.toContain("read:feed");
      if (blockedSelector === "body")
        expect(events).not.toContain("read:access");
    },
  );

  it("rejects mismatched communities and changed page URLs", async () => {
    const foreign = fixture({
      page: { posts: [{ ...post, subreddit: "OtherServer" }], next: null },
    });
    await expect(
      readRedditFeedPage(foreign.browser, {
        subreddit: community,
        limit: 100,
        account: "the_storm_mc",
      }),
    ).rejects.toThrow(/identity|different community/);
    const changed = fixture();
    let reads = 0;
    changed.browser.currentUrl = async () =>
      reads++ === 0 ? feedUrl : `${feedUrl}?after=t3_different`;
    await expect(
      readRedditFeedPage(changed.browser, {
        subreddit: community,
        limit: 100,
        account: "the_storm_mc",
      }),
    ).rejects.toThrow("changed during");
  });

  it("returns an empty final page as observed rather than inventing an expired cursor", async () => {
    const { browser } = fixture({ page: { posts: [], next: null } });
    expect(
      await readRedditFeedPage(browser, {
        subreddit: community,
        limit: 100,
        account: "the_storm_mc",
      }),
    ).toEqual({ posts: [], next: null });
  });

  it("detects a cursor redirected to the first page before reading listing rows", async () => {
    const { browser, events } = fixture();
    await expect(
      readRedditFeedPage(browser, {
        subreddit: community,
        limit: 100,
        account: "the_storm_mc",
        after: `${feedUrl}?count=25&after=t3_abc123`,
      }),
    ).rejects.toMatchObject({
      kind: "cursor",
      message: "Reddit redirected away from the requested listing page",
    });
    expect(events).not.toContain("read:feed");
  });

  it("accepts a cursor URL with reordered query parameters", async () => {
    const { browser } = fixture({
      url: `${feedUrl}?after=t3_abc123&count=25`,
      page: { posts: [], next: null },
    });
    await expect(
      readRedditFeedPage(browser, {
        subreddit: community,
        limit: 100,
        account: "the_storm_mc",
        after: `${feedUrl}?count=25&after=t3_abc123`,
      }),
    ).resolves.toEqual({ posts: [], next: null });
  });

  it("reads rules only from the exact observed community page after a scoped scan", async () => {
    const { browser, events } = fixture({
      url: `https://old.reddit.com/r/${community}/about/rules/`,
    });
    expect(
      await readRedditRules(browser, {
        subreddit: community,
        account: "the_storm_mc",
      }),
    ).toBe(
      "Relevant replies from server owners are welcome. No unsolicited DMs.",
    );
    expect(events).toEqual([
      "scan:body",
      "read:access",
      "scan:.subreddit-rules-page, .rules-page",
      "read:rules",
    ]);
    const wrongPage = fixture({
      url: "https://old.reddit.com/r/OtherServer/about/rules/",
    });
    await expect(
      readRedditRules(wrongPage.browser, {
        subreddit: community,
        account: "the_storm_mc",
      }),
    ).rejects.toThrow("outside the configured community");
    expect(wrongPage.events).not.toContain("read:rules");
  });
});

describe("observed Reddit account blockers", () => {
  it.each([
    { title: "Submit", composerChallenge: true },
    { title: "Blocked by network security", composerChallenge: false },
  ])(
    "classifies a challenge on a page titled $title",
    ({ title, composerChallenge }) => {
      const widget = {
        closest: (selector: string) =>
          selector === "form#newlink" ? {} : null,
      };
      const result: unknown = runInNewContext(redditBrowserAccessScript, {
        location: new URL(
          "https://old.reddit.com/r/MinecraftServerFinder/submit",
        ),
        performance: { getEntriesByType: () => [] },
        document: {
          title,
          body: { innerText: "Submit a new text post" },
          querySelectorAll: () => [],
          querySelector: (selector: string) => {
            if (selector === "#header-bottom-right .user a")
              return { textContent: "the_storm_mc" };
            return selector.startsWith(".g-recaptcha") ? widget : null;
          },
        },
      });
      expect(result).toMatchObject({ challenge: true, composerChallenge });
    },
  );

  it("halts a signed-in composer challenge locally and retains global enforcement for other challenges", async () => {
    const scopedAccess = {
      ...access,
      challenge: true,
      composerChallenge: true,
    };
    expect(() =>
      assertRedditBrowserAccess(scopedAccess, "the_storm_mc"),
    ).toThrow("verification to submit in this composer");
    expect(() =>
      assertRedditBrowserAccess(
        { ...scopedAccess, loggedInUsername: null },
        "the_storm_mc",
      ),
    ).toThrow("browser security challenge");
    let failed = false;
    const account = new RedditBrowserAccount({
      signal: new AbortController().signal,
      redditAccount: {
        failure: () => {
          failed = true;
          return Promise.resolve();
        },
        success: () => Promise.resolve(),
      },
    });
    await reportRedditBrowserFailure(
      account.options,
      new RedditBrowserReadError("composer-challenge", "Verification required"),
    );
    expect(() => account.assertRequest("/tabs/composer/action")).toThrow(
      "Verification required",
    );
    expect(() =>
      account.assertRequest("/v1/tabs/composer/close"),
    ).not.toThrow();
    expect(failed).toBe(false);
  });

  it.each([
    { change: { loggedInUsername: null }, kind: "identity" },
    { change: { oldReddit: false, loggedInUsername: null }, kind: "page" },
    { change: { loggedInUsername: "different_user" }, kind: "identity" },
    { change: { challenge: true }, kind: "challenge" },
    { change: { rateLimited: true }, kind: "rate-limit" },
    { change: { cursorExpired: true }, kind: "cursor" },
  ])("classifies $kind before reading the feed", async ({ change, kind }) => {
    const { browser, events } = fixture({ access: { ...access, ...change } });
    await expect(
      readRedditFeedPage(browser, {
        subreddit: community,
        limit: 100,
        account: "the_storm_mc",
      }),
    ).rejects.toMatchObject({ kind });
    expect(events).not.toContain("read:feed");
  });

  it("retains the observed rate-limit deadline and prioritizes it over logged-out markup", () => {
    let failure: unknown;
    try {
      assertRedditBrowserAccess(
        {
          ...access,
          rateLimited: true,
          retryAfterSeconds: 120,
          loggedInUsername: null,
        },
        "the_storm_mc",
        Date.parse("2026-11-20T18:00:00Z"),
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(RedditBrowserReadError);
    expect(failure).toMatchObject({
      kind: "rate-limit",
      retryAt: "2026-11-20T18:02:00.000Z",
    });
  });
});

describe("same-feed Next validation", () => {
  it("accepts only an initial feed URL or observed after/count pagination", () => {
    expect(validateRedditFeedPageUrl(feedUrl, community)).toBe(feedUrl);
    expect(
      validateRedditFeedPageUrl(
        `${feedUrl}?after=t3_abc123&count=100`,
        community,
      ),
    ).toBe(`${feedUrl}?after=t3_abc123&count=100`);
  });
  it.each([
    "http://old.reddit.com/r/MinecraftServer/new/",
    "https://www.reddit.com/r/MinecraftServer/new/",
    "https://old.reddit.com/r/OtherServer/new/",
    "https://old.reddit.com/r/MinecraftServer/hot/",
    "https://old.reddit.com/r/MinecraftServer/new/?before=t3_abc",
    "https://old.reddit.com/r/MinecraftServer/new/?after=t3_abc&after=t3_def",
    "https://old.reddit.com/r/MinecraftServer/new/?after=https://evil.example",
    "https://old.reddit.com/r/MinecraftServer/new/?after=t3_abc&count=-1",
    "https://old.reddit.com/r/MinecraftServer/new/?count=25",
    "https://old.reddit.com/r/MinecraftServer/new/#publish",
    "https://user:password@old.reddit.com/r/MinecraftServer/new/",
  ])("rejects %s", (url) => {
    expect(() => validateRedditFeedPageUrl(url, community)).toThrow(
      RedditBrowserReadError,
    );
  });
});

function readRules(page: { innerText: string } | null): unknown {
  return runInNewContext(redditRulesScript, {
    document: { querySelector: () => page },
  });
}

describe("old Reddit rules page", () => {
  it("reads a rendered page without rules as a community that posted none", () => {
    expect(readRules({ innerText: "  " })).toBe(
      "This community has posted no rules.",
    );
    expect(readRules({ innerText: " 1. Be kind " })).toBe("1. Be kind");
  });

  it("fails when the rules page did not render", () => {
    expect(() => readRules(null)).toThrow("Old Reddit rules did not render");
  });
});
