import { describe, expect, test } from "vitest";
import { createFixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import { createLiveHnProxy } from "./client.ts";
import { createFixtureHnProxy } from "./fixture.ts";
import { HnProxyError } from "./types.ts";

type MockFetchHandler = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response> | Response;

function makeMockFetch(handler: MockFetchHandler): typeof fetch {
  return Object.assign(
    (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      Promise.resolve(handler(input, init)),
    {
      preconnect: (): void => undefined,
    },
  );
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

const LOGGED_IN_HEADER =
  '<span class="pagetop"><a id="me" href="user?id=alice">alice</a> (420)</span>';

describe("createLiveHnProxy account list sync", () => {
  test("throttles syncAccountLists to once per 10 minutes per account", async () => {
    let nowMs = 10_000_000;
    let fetchCount = 0;
    const fetchImpl = makeMockFetch((input) => {
      fetchCount += 1;
      const url = requestUrl(input);
      if (url.includes("/upvoted?")) {
        return new Response(
          `<html><body>${LOGGED_IN_HEADER}<table><tr class="athing" id="40001001"></tr></table></body></html>`,
          { status: 200 },
        );
      }
      if (url.includes("comments=t")) {
        return new Response(
          `<html><body>${LOGGED_IN_HEADER}<table><tr class="athing comtr" id="40002001"></tr></table></body></html>`,
          { status: 200 },
        );
      }
      return new Response(
        `<html><body>${LOGGED_IN_HEADER}<table><tr class="athing" id="40001002"></tr></table></body></html>`,
        { status: 200 },
      );
    });

    const proxy = createLiveHnProxy({ fetchImpl, now: () => nowMs });
    const first = await proxy.syncAccountLists(
      "acct-1",
      "alice&token-123",
      "alice",
    );
    expect(first).toEqual({
      upvotedIds: [40_001_001],
      favoritedIds: [40_001_002, 40_002_001],
      hiddenIds: [40_001_002],
      karma: 420,
    });
    expect(fetchCount).toBe(5);

    // Second call within 10 minutes hits cache without fetching.
    nowMs += 5 * 60_000;
    const cached = await proxy.syncAccountLists(
      "acct-1",
      "alice&token-123",
      "alice",
    );
    expect(cached).toEqual(first);
    expect(fetchCount).toBe(5);

    // After 10 minutes elapse, fetches fresh lists.
    nowMs += 6 * 60_000;
    await proxy.syncAccountLists("acct-1", "alice&token-123", "alice");
    expect(fetchCount).toBe(10);
  });

  test("refetches synced lists after a favorite removes an entry", async () => {
    let favorited = true;
    const fetchImpl = makeMockFetch((input) => {
      const url = requestUrl(input);
      if (url.includes("/item?")) {
        return new Response(
          `<html><body>${LOGGED_IN_HEADER}<a href="fave?id=40001002&amp;auth=a1&amp;un=t">un-favorite</a></body></html>`,
        );
      }
      if (url.includes("/fave?")) {
        favorited = false;
        return new Response(null, {
          status: 302,
          headers: { Location: "favorites?id=alice" },
        });
      }
      const row =
        favorited && url.includes("/favorites?")
          ? '<table><tr class="athing" id="40001002"></tr></table>'
          : "";
      return new Response(
        `<html><body>${LOGGED_IN_HEADER}${row}</body></html>`,
      );
    });
    const proxy = createLiveHnProxy({ fetchImpl });
    const before = await proxy.syncAccountLists(
      "acct-1",
      "alice&token-123",
      "alice",
    );
    expect(before.favoritedIds).toEqual([40_001_002]);

    await proxy.favorite("acct-1", "alice&token-123", 40_001_002, false);

    const after = await proxy.syncAccountLists(
      "acct-1",
      "alice&token-123",
      "alice",
    );
    expect(after.favoritedIds).toEqual([]);
  });
});

describe("createLiveHnProxy authentication", () => {
  test("logs in with password, extracts Set-Cookie, and verifies karma", async () => {
    const calls: { url: string; method: string; body: string }[] = [];
    const fetchImpl = makeMockFetch((input, init) => {
      const url = requestUrl(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      calls.push({ url, method, body });

      if (url === "https://news.ycombinator.com/login" && method === "POST") {
        return new Response("", {
          status: 302,
          headers: {
            Location: "news",
            "Set-Cookie": "user=alice&session-abc; HttpOnly; Secure; Path=/",
          },
        });
      }
      if (url === "https://news.ycombinator.com/news") {
        return new Response(`<html><body>${LOGGED_IN_HEADER}</body></html>`, {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    });

    const proxy = createLiveHnProxy({ fetchImpl });
    const result = await proxy.loginWithPassword(
      "alice",
      "secret-pw",
      "198.51.100.1",
    );

    expect(result).toEqual({
      username: "alice",
      cookie: "alice&session-abc",
      karma: 420,
    });
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toContain("acct=alice");
    expect(calls[1]?.url).toBe("https://news.ycombinator.com/news");
  });

  test("rejects bad login without leaking password in error message", async () => {
    const fetchImpl = makeMockFetch(
      () =>
        new Response("<html><body>Bad login.</body></html>", { status: 200 }),
    );
    const proxy = createLiveHnProxy({ fetchImpl });

    let caught: unknown;
    try {
      await proxy.loginWithPassword(
        "alice",
        "super-secret-password-999",
        "198.51.100.2",
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HnProxyError);
    if (caught instanceof HnProxyError) {
      expect(caught.code).toBe("HN_INVALID_CREDENTIALS");
      expect(caught.message).not.toContain("super-secret-password-999");
    }
  });

  test("verifies raw cookie login with optional user= prefix", async () => {
    const fetchImpl = makeMockFetch(
      () =>
        new Response(`<html><body>${LOGGED_IN_HEADER}</body></html>`, {
          status: 200,
        }),
    );
    const proxy = createLiveHnProxy({ fetchImpl });

    const result = await proxy.loginWithCookie(
      "user=alice&token-123",
      "198.51.100.3",
    );
    expect(result).toEqual({
      username: "alice",
      cookie: "alice&token-123",
      karma: 420,
    });
  });
});

describe("createLiveHnProxy actions and circuit breaker", () => {
  test("performs two-step vote and surfaces session expiry with fallbackUrl", async () => {
    const visited: string[] = [];
    const fetchImpl = makeMockFetch((input) => {
      const url = requestUrl(input);
      visited.push(url);
      if (url === "https://news.ycombinator.com/item?id=40001001") {
        return new Response(
          `<html><body>${LOGGED_IN_HEADER}<a id="up_40001001" href="vote?id=40001001&amp;how=up&amp;auth=auth-xyz">up</a></body></html>`,
          { status: 200 },
        );
      }
      if (
        url ===
        "https://news.ycombinator.com/vote?id=40001001&how=up&auth=auth-xyz"
      ) {
        return new Response("", { status: 302 });
      }
      return new Response(
        "<html><body><a href='login'>login</a></body></html>",
        {
          status: 200,
        },
      );
    });

    const proxy = createLiveHnProxy({ fetchImpl });
    await proxy.vote("acct-1", "alice&token-123", 40_001_001, "up");
    expect(visited).toEqual([
      "https://news.ycombinator.com/item?id=40001001",
      "https://news.ycombinator.com/vote?id=40001001&how=up&auth=auth-xyz",
    ]);

    let expiredError: unknown;
    try {
      await proxy.vote("acct-1", "alice&stale", 40_001_999, "up");
    } catch (error) {
      expiredError = error;
    }
    expect(expiredError).toBeInstanceOf(HnProxyError);
    if (expiredError instanceof HnProxyError) {
      expect(expiredError.code).toBe("HN_SESSION_EXPIRED");
      expect(expiredError.fallbackUrl).toBe(
        "https://news.ycombinator.com/item?id=40001999",
      );
    }
  });

  test("posts reply using extracted HMAC and returns commentId from redirect Location", async () => {
    let postedBody = "";
    const fetchImpl = makeMockFetch((input, init) => {
      const url = requestUrl(input);
      if (url === "https://news.ycombinator.com/item?id=40001001") {
        return new Response(
          `<html><body>${LOGGED_IN_HEADER}
            <form action="comment" method="post">
              <input type="hidden" name="parent" value="40001001">
              <input type="hidden" name="hmac" value="reply-hmac-99">
            </form>
          </body></html>`,
          { status: 200 },
        );
      }
      if (
        url === "https://news.ycombinator.com/comment" &&
        init?.method === "POST"
      ) {
        postedBody = typeof init.body === "string" ? init.body : "";
        return new Response("", {
          status: 302,
          headers: { Location: "item?id=40001001#40009999" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const proxy = createLiveHnProxy({ fetchImpl });
    const res = await proxy.reply(
      "acct-1",
      "alice&token-123",
      40_001_001,
      "Great write-up!",
    );
    expect(res).toEqual({ commentId: 40_009_999 });
    expect(postedBody).toContain("hmac=reply-hmac-99");
    expect(postedBody).toContain("text=Great+write-up%21");
  });

  test("opens circuit breaker after 3 consecutive 429 responses and short-circuits with fallbackUrl", async () => {
    let nowMs = 20_000_000;
    let fetchCalls = 0;
    const fetchImpl = makeMockFetch(() => {
      fetchCalls += 1;
      return new Response("Too fast", { status: 429 });
    });

    const proxy = createLiveHnProxy({ fetchImpl, now: () => nowMs });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        proxy.vote("acct-1", "alice&token-123", 40_001_001, "up"),
      ).rejects.toThrow(HnProxyError);
    }
    expect(fetchCalls).toBe(3);
    expect(proxy.isCircuitOpen()).toBe(true);

    // 4th call short-circuits without hitting fetchImpl.
    let circuitErr: unknown;
    try {
      await proxy.vote("acct-1", "alice&token-123", 40_001_001, "up");
    } catch (error) {
      circuitErr = error;
    }
    expect(fetchCalls).toBe(3);
    expect(circuitErr).toBeInstanceOf(HnProxyError);
    if (circuitErr instanceof HnProxyError) {
      expect(circuitErr.code).toBe("HN_RATE_LIMITED");
      expect(circuitErr.fallbackUrl).toBe(
        "https://news.ycombinator.com/item?id=40001001",
      );
      expect(circuitErr.retryAfterSeconds).toBe(60);
    }

    // After 60s cooldown, half-open probe hits fetchImpl again.
    nowMs += 60_000;
    expect(proxy.isCircuitOpen()).toBe(false);
    await expect(
      proxy.vote("acct-1", "alice&token-123", 40_001_001, "up"),
    ).rejects.toThrow(HnProxyError);
    expect(fetchCalls).toBe(4);
    expect(proxy.isCircuitOpen()).toBe(true);
  });
});

describe("createFixtureHnProxy and createFixtureHnUpstream", () => {
  test("authenticates fixture accounts, tracks lists, and mutates fixture upstream", async () => {
    const upstream = createFixtureHnUpstream();
    const proxy = createFixtureHnProxy(upstream);

    const login = await proxy.loginWithPassword(
      "alice",
      "password",
      "127.0.0.1",
    );
    expect(login.username).toBe("alice");
    expect(login.cookie).toBe("alice&fixture-token");

    await expect(
      proxy.loginWithPassword("alice", "badpass", "127.0.0.1"),
    ).rejects.toMatchObject({ code: "HN_INVALID_CREDENTIALS" });

    const cookieLogin = await proxy.loginWithCookie(
      "alice&fixture-token",
      "127.0.0.1",
    );
    expect(cookieLogin.username).toBe("alice");

    await proxy.vote("acct-1", login.cookie, 40_001_001, "up");
    await proxy.favorite("acct-1", login.cookie, 40_001_001, true);
    const lists = await proxy.syncAccountLists("acct-1", login.cookie, "alice");
    expect(lists).toEqual({
      upvotedIds: [40_001_001],
      favoritedIds: [40_001_001],
      hiddenIds: [],
      karma: 1420,
    });

    const { commentId } = await proxy.reply(
      "acct-1",
      login.cookie,
      40_001_001,
      "Fixture reply",
    );
    expect(commentId).not.toBeNull();
    if (commentId !== null) {
      await proxy.editComment(
        "acct-1",
        login.cookie,
        commentId,
        "Updated reply",
      );
      const edited = await upstream.getItemDetail(commentId);
      expect(edited?.textBlocks).toEqual([
        {
          type: "paragraph",
          children: [{ type: "text", value: "Updated reply" }],
        },
      ]);

      await proxy.deleteComment("acct-1", login.cookie, commentId);
      const afterDelete = await upstream.getItemDetail(commentId);
      expect(afterDelete?.textBlocks).toEqual([]);
    }

    const { itemId } = await proxy.submitStory("acct-1", login.cookie, {
      title: "Show HN: Fixture story",
      url: "https://example.com/demo",
    });
    expect(itemId).not.toBeNull();
    const topFeed = await upstream.getFeedPage("top", 0, 5);
    expect(topFeed.items[0]?.id).toBe(itemId);

    upstream.reset();
    const resetTop = await upstream.getFeedPage("top", 0, 5);
    expect(resetTop.items[0]?.id).toBe(40_001_001);
  });
});
