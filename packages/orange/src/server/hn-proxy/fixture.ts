import type { FixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import { hnItemUrl, hnReplyUrl } from "@shepherdjerred/orange/shared/links.ts";
import {
  HnProxyError,
  type HnLoginResult,
  type HnProxy,
  type HnSubmitInput,
  type HnSyncedLists,
} from "./types.ts";

const USERNAME_PATTERN = /^[\w-]{1,64}$/u;
const FIXTURE_TOKEN_SUFFIX = "&fixture-token";
const FIXTURE_KARMA = 1420;

type AccountListState = {
  readonly upvoted: Set<number>;
  readonly favorited: Set<number>;
  readonly hidden: Set<number>;
};

function parseFixtureCookie(rawCookie: string): {
  readonly username: string;
  readonly cookie: string;
} | null {
  const trimmed = rawCookie.trim();
  const normalized = trimmed.startsWith("user=")
    ? trimmed.slice(5).trim()
    : trimmed;
  if (!normalized.endsWith(FIXTURE_TOKEN_SUFFIX)) {
    return null;
  }
  const username = normalized.slice(0, -FIXTURE_TOKEN_SUFFIX.length);
  if (!USERNAME_PATTERN.test(username)) {
    return null;
  }
  return { username, cookie: normalized };
}

function requireFixtureUsername(cookie: string, fallbackUrl: string): string {
  const parsed = parseFixtureCookie(cookie);
  if (parsed === null) {
    throw new HnProxyError(
      "HN_SESSION_EXPIRED",
      "Fixture Hacker News session expired",
      { fallbackUrl },
    );
  }
  return parsed.username;
}

function loginWithPassword(
  username: string,
  password: string,
  _clientIp: string,
): Promise<HnLoginResult> {
  const trimmed = username.trim();
  if (password !== "password" || !USERNAME_PATTERN.test(trimmed)) {
    return Promise.reject(
      new HnProxyError(
        "HN_INVALID_CREDENTIALS",
        "Invalid Hacker News username or password",
      ),
    );
  }
  return Promise.resolve({
    username: trimmed,
    cookie: `${trimmed}${FIXTURE_TOKEN_SUFFIX}`,
    karma: FIXTURE_KARMA,
  });
}

function loginWithCookie(
  rawCookie: string,
  _clientIp: string,
): Promise<HnLoginResult> {
  const parsed = parseFixtureCookie(rawCookie);
  if (parsed === null) {
    return Promise.reject(
      new HnProxyError(
        "HN_INVALID_CREDENTIALS",
        "Invalid Hacker News session cookie",
      ),
    );
  }
  return Promise.resolve({
    username: parsed.username,
    cookie: parsed.cookie,
    karma: FIXTURE_KARMA,
  });
}

function alwaysClosedCircuit(): boolean {
  return false;
}

function flagFixtureItem(
  _accountKey: string,
  cookie: string,
  itemId: number,
  _flagged: boolean,
): Promise<void> {
  requireFixtureUsername(cookie, hnItemUrl(itemId));
  return Promise.resolve();
}

function vouchFixtureItem(
  _accountKey: string,
  cookie: string,
  itemId: number,
): Promise<void> {
  requireFixtureUsername(cookie, hnItemUrl(itemId));
  return Promise.resolve();
}

function editFixtureStory(
  _accountKey: string,
  cookie: string,
  itemId: number,
  _input: { readonly title: string; readonly text?: string | undefined },
): Promise<void> {
  requireFixtureUsername(cookie, hnItemUrl(itemId));
  return Promise.resolve();
}

export function createFixtureHnProxy(upstream: FixtureHnUpstream): HnProxy {
  const accountStates = new Map<string, AccountListState>();

  function getAccountState(accountKey: string): AccountListState {
    const existing = accountStates.get(accountKey);
    if (existing !== undefined) {
      return existing;
    }
    const created: AccountListState = {
      upvoted: new Set<number>(),
      favorited: new Set<number>(),
      hidden: new Set<number>(),
    };
    accountStates.set(accountKey, created);
    return created;
  }

  function vote(
    accountKey: string,
    cookie: string,
    itemId: number,
    direction: "up" | "down" | "un",
  ): Promise<void> {
    requireFixtureUsername(cookie, hnItemUrl(itemId));
    const state = getAccountState(accountKey);
    if (direction === "up") {
      state.upvoted.add(itemId);
    } else {
      state.upvoted.delete(itemId);
    }
    return Promise.resolve();
  }

  function favorite(
    accountKey: string,
    cookie: string,
    itemId: number,
    favorited: boolean,
  ): Promise<void> {
    requireFixtureUsername(cookie, hnItemUrl(itemId));
    const state = getAccountState(accountKey);
    if (favorited) {
      state.favorited.add(itemId);
    } else {
      state.favorited.delete(itemId);
    }
    return Promise.resolve();
  }

  function hide(
    accountKey: string,
    cookie: string,
    itemId: number,
    hidden: boolean,
  ): Promise<void> {
    requireFixtureUsername(cookie, hnItemUrl(itemId));
    const state = getAccountState(accountKey);
    if (hidden) {
      state.hidden.add(itemId);
    } else {
      state.hidden.delete(itemId);
    }
    return Promise.resolve();
  }

  function reply(
    _accountKey: string,
    cookie: string,
    parentId: number,
    text: string,
  ): Promise<{ readonly commentId: number | null }> {
    const username = requireFixtureUsername(cookie, hnReplyUrl(parentId));
    const commentId = upstream.addComment(parentId, username, text);
    return Promise.resolve({ commentId });
  }

  function editComment(
    _accountKey: string,
    cookie: string,
    itemId: number,
    text: string,
  ): Promise<void> {
    requireFixtureUsername(cookie, hnItemUrl(itemId));
    upstream.editComment(itemId, text);
    return Promise.resolve();
  }

  function deleteComment(
    _accountKey: string,
    cookie: string,
    itemId: number,
  ): Promise<void> {
    requireFixtureUsername(cookie, hnItemUrl(itemId));
    upstream.deleteComment(itemId);
    return Promise.resolve();
  }

  function submitStory(
    _accountKey: string,
    cookie: string,
    input: HnSubmitInput,
  ): Promise<{ readonly itemId: number | null }> {
    const username = requireFixtureUsername(
      cookie,
      "https://news.ycombinator.com/submit",
    );
    const itemId = upstream.addStory(
      username,
      input.title,
      input.url,
      input.text,
    );
    return Promise.resolve({ itemId });
  }

  function syncAccountLists(
    accountKey: string,
    cookie: string,
    _username: string,
  ): Promise<HnSyncedLists> {
    requireFixtureUsername(cookie, "https://news.ycombinator.com/news");
    const state = getAccountState(accountKey);
    return Promise.resolve({
      upvotedIds: [...state.upvoted],
      favoritedIds: [...state.favorited],
      hiddenIds: [...state.hidden],
      karma: FIXTURE_KARMA,
    });
  }

  return {
    loginWithPassword,
    loginWithCookie,
    vote,
    flag: flagFixtureItem,
    vouch: vouchFixtureItem,
    favorite,
    hide,
    reply,
    editComment,
    editStory: editFixtureStory,
    deleteComment,
    submitStory,
    syncAccountLists,
    isCircuitOpen: alwaysClosedCircuit,
  };
}
