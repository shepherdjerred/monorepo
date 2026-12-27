import { hnItemUrl, hnReplyUrl } from "@shepherdjerred/orange/shared/links.ts";
import {
  assertActionSucceeded,
  assertAllowed,
  assertAuthenticatedPage,
  HN_ORIGIN,
  normalizeCookie,
  parseItemIdFromLocation,
  requestHn,
  type FetchOutcome,
  type ProxyRuntime,
} from "./client-http.ts";
import { extractReplyHmac } from "./html-parser-forms.ts";
import {
  extractItemIdsFromList,
  extractLoggedInUsername,
  extractUserCookieFromSetCookie,
} from "./html-parser.ts";
import {
  HnProxyError,
  type HnLoginResult,
  type HnSyncedLists,
} from "./types.ts";

const SYNC_THROTTLE_MS = 10 * 60_000;

export type SyncCacheEntry = {
  readonly syncedAtMs: number;
  readonly lists: HnSyncedLists;
};

export async function performItemLinkAction(
  runtime: ProxyRuntime,
  spec: {
    readonly action: string;
    readonly accountKey: string;
    readonly cookie: string;
    readonly itemId: number;
    readonly extractLink: (html: string) => string | null;
  },
): Promise<void> {
  const fallbackUrl = hnItemUrl(spec.itemId);
  assertAllowed(runtime, runtime.rateLimiter.checkUserWrite(spec.accountKey), {
    action: spec.action,
    outcome: "user_rate_limited",
    fallbackUrl,
  });
  const page = await requestHn(runtime, {
    action: spec.action,
    path: `item?id=${String(spec.itemId)}`,
    method: "GET",
    cookie: spec.cookie,
    fallbackUrl,
  });
  assertAuthenticatedPage(runtime.onMetric, page, spec.action, fallbackUrl);
  const link = spec.extractLink(page.body);
  if (link === null) {
    runtime.onMetric?.(spec.action, "action_unavailable");
    throw new HnProxyError(
      "HN_ACTION_UNAVAILABLE",
      `Action "${spec.action}" is unavailable on HN`,
      { fallbackUrl },
    );
  }
  const result = await requestHn(runtime, {
    action: spec.action,
    path: link,
    method: "GET",
    cookie: spec.cookie,
    fallbackUrl,
  });
  assertActionSucceeded(runtime.onMetric, result, spec.action, fallbackUrl);
  runtime.onMetric?.(spec.action, "ok");
}

export async function performFormPostAction(
  runtime: ProxyRuntime,
  spec: {
    readonly action: string;
    readonly accountKey: string;
    readonly cookie: string;
    readonly getPath: string;
    readonly postPath: string;
    readonly fallbackUrl: string;
    readonly buildBody: (html: string) => URLSearchParams | null;
  },
): Promise<FetchOutcome> {
  assertAllowed(runtime, runtime.rateLimiter.checkUserWrite(spec.accountKey), {
    action: spec.action,
    outcome: "user_rate_limited",
    fallbackUrl: spec.fallbackUrl,
  });
  const page = await requestHn(runtime, {
    action: spec.action,
    path: spec.getPath,
    method: "GET",
    cookie: spec.cookie,
    fallbackUrl: spec.fallbackUrl,
  });
  assertAuthenticatedPage(
    runtime.onMetric,
    page,
    spec.action,
    spec.fallbackUrl,
  );
  const formBody = spec.buildBody(page.body);
  if (formBody === null) {
    runtime.onMetric?.(spec.action, "action_unavailable");
    throw new HnProxyError(
      "HN_ACTION_UNAVAILABLE",
      `Action "${spec.action}" is unavailable on HN`,
      { fallbackUrl: spec.fallbackUrl },
    );
  }
  const outcome = await requestHn(runtime, {
    action: spec.action,
    path: spec.postPath,
    method: "POST",
    cookie: spec.cookie,
    formBody,
    fallbackUrl: spec.fallbackUrl,
  });
  assertActionSucceeded(
    runtime.onMetric,
    outcome,
    spec.action,
    spec.fallbackUrl,
  );
  runtime.onMetric?.(spec.action, "ok");
  return outcome;
}

async function resolveReplyHmac(
  runtime: ProxyRuntime,
  cookie: string,
  parentId: number,
  fallbackUrl: string,
): Promise<string | null> {
  const itemPage = await requestHn(runtime, {
    action: "reply",
    path: `item?id=${String(parentId)}`,
    method: "GET",
    cookie,
    fallbackUrl,
  });
  assertAuthenticatedPage(runtime.onMetric, itemPage, "reply", fallbackUrl);
  const direct = extractReplyHmac(itemPage.body, parentId);
  if (direct !== null) return direct;
  const replyPage = await requestHn(runtime, {
    action: "reply",
    path: `reply?id=${String(parentId)}`,
    method: "GET",
    cookie,
    fallbackUrl,
  });
  assertAuthenticatedPage(runtime.onMetric, replyPage, "reply", fallbackUrl);
  return extractReplyHmac(replyPage.body, parentId);
}

export async function loginWithPasswordAction(
  runtime: ProxyRuntime,
  username: string,
  password: string,
  clientIp: string,
): Promise<HnLoginResult> {
  const fallbackUrl = `${HN_ORIGIN}/login`;
  assertAllowed(runtime, runtime.rateLimiter.checkLoginAttempt(clientIp), {
    action: "login",
    outcome: "rate_limited",
    fallbackUrl,
  });
  const trimmedUser = username.trim();
  if (trimmedUser.length === 0 || password.length === 0) {
    runtime.onMetric?.("login", "invalid_credentials");
    throw new HnProxyError(
      "HN_INVALID_CREDENTIALS",
      "Invalid Hacker News username or password",
    );
  }
  const loginOutcome = await requestHn(runtime, {
    action: "login",
    path: "login",
    method: "POST",
    formBody: new URLSearchParams({
      acct: trimmedUser,
      pw: password,
      goto: "news",
    }),
    fallbackUrl,
  });
  const extracted = extractUserCookieFromSetCookie(loginOutcome.headers);
  if (extracted === null) {
    runtime.onMetric?.("login", "invalid_credentials");
    throw new HnProxyError(
      "HN_INVALID_CREDENTIALS",
      "Invalid Hacker News username or password",
    );
  }
  const verifyOutcome = await requestHn(runtime, {
    action: "login_verify",
    path: "news",
    method: "GET",
    cookie: extracted.cookie,
    fallbackUrl,
  });
  const verified = extractLoggedInUsername(verifyOutcome.body);
  runtime.onMetric?.("login", "ok");
  return {
    username: verified?.username ?? extracted.username,
    cookie: extracted.cookie,
    karma: verified?.karma ?? null,
  };
}

export async function loginWithCookieAction(
  runtime: ProxyRuntime,
  rawCookie: string,
  clientIp: string,
): Promise<HnLoginResult> {
  const fallbackUrl = `${HN_ORIGIN}/login`;
  assertAllowed(runtime, runtime.rateLimiter.checkLoginAttempt(clientIp), {
    action: "login_cookie",
    outcome: "rate_limited",
    fallbackUrl,
  });
  const normalized = normalizeCookie(rawCookie);
  if (normalized === null) {
    runtime.onMetric?.("login_cookie", "invalid_credentials");
    throw new HnProxyError(
      "HN_INVALID_CREDENTIALS",
      "Hacker News user cookie format is invalid",
    );
  }
  const outcome = await requestHn(runtime, {
    action: "login_cookie",
    path: "news",
    method: "GET",
    cookie: normalized,
    fallbackUrl,
  });
  const loggedIn = extractLoggedInUsername(outcome.body);
  if (loggedIn === null) {
    runtime.onMetric?.("login_cookie", "invalid_credentials");
    throw new HnProxyError(
      "HN_INVALID_CREDENTIALS",
      "Hacker News session cookie is invalid",
    );
  }
  runtime.onMetric?.("login_cookie", "ok");
  return {
    username: loggedIn.username,
    cookie: normalized,
    karma: loggedIn.karma,
  };
}

export async function replyToItemAction(
  runtime: ProxyRuntime,
  input: {
    readonly accountKey: string;
    readonly cookie: string;
    readonly parentId: number;
    readonly text: string;
  },
): Promise<{ readonly commentId: number | null }> {
  const fallbackUrl = hnReplyUrl(input.parentId);
  assertAllowed(runtime, runtime.rateLimiter.checkUserWrite(input.accountKey), {
    action: "reply",
    outcome: "user_rate_limited",
    fallbackUrl,
  });
  const hmac = await resolveReplyHmac(
    runtime,
    input.cookie,
    input.parentId,
    fallbackUrl,
  );
  if (hmac === null) {
    runtime.onMetric?.("reply", "action_unavailable");
    throw new HnProxyError(
      "HN_ACTION_UNAVAILABLE",
      "Reply form is unavailable on HN",
      { fallbackUrl },
    );
  }
  const postOutcome = await requestHn(runtime, {
    action: "reply",
    path: "comment",
    method: "POST",
    cookie: input.cookie,
    formBody: new URLSearchParams({
      parent: String(input.parentId),
      goto: `item?id=${String(input.parentId)}`,
      hmac,
      text: input.text,
    }),
    fallbackUrl,
  });
  assertActionSucceeded(runtime.onMetric, postOutcome, "reply", fallbackUrl);
  runtime.onMetric?.("reply", "ok");
  return {
    commentId: parseItemIdFromLocation(
      postOutcome.headers.get("location"),
      input.parentId,
    ),
  };
}

export async function syncAccountListsAction(
  deps: {
    readonly runtime: ProxyRuntime;
    readonly syncCache: Map<string, SyncCacheEntry>;
    readonly now: () => number;
  },
  input: {
    readonly accountKey: string;
    readonly cookie: string;
    readonly username: string;
  },
): Promise<HnSyncedLists> {
  const { runtime, syncCache, now } = deps;
  const cached = syncCache.get(input.accountKey);
  if (cached !== undefined && now() - cached.syncedAtMs < SYNC_THROTTLE_MS) {
    runtime.onMetric?.("sync_lists", "throttled_cache");
    return cached.lists;
  }
  const encoded = encodeURIComponent(input.username);
  const fallbackUrl = `${HN_ORIGIN}/user?id=${encoded}`;
  const getListPage = (path: string): Promise<FetchOutcome> =>
    requestHn(runtime, {
      action: "sync_lists",
      path,
      method: "GET",
      cookie: input.cookie,
      fallbackUrl,
    });
  const upvotedPage = await getListPage(`upvoted?id=${encoded}`);
  const authed = assertAuthenticatedPage(
    runtime.onMetric,
    upvotedPage,
    "sync_lists",
    fallbackUrl,
  );
  const [upvotedComments, favStories, favComments, hiddenPage] =
    await Promise.all([
      getListPage(`upvoted?id=${encoded}&comments=t`),
      getListPage(`favorites?id=${encoded}`),
      getListPage(`favorites?id=${encoded}&comments=t`),
      getListPage(`hidden?id=${encoded}`),
    ]);
  const lists: HnSyncedLists = {
    upvotedIds: [
      ...new Set<number>([
        ...extractItemIdsFromList(upvotedPage.body),
        ...extractItemIdsFromList(upvotedComments.body),
      ]),
    ],
    favoritedIds: [
      ...new Set<number>([
        ...extractItemIdsFromList(favStories.body),
        ...extractItemIdsFromList(favComments.body),
      ]),
    ],
    hiddenIds: extractItemIdsFromList(hiddenPage.body),
    karma: authed.karma,
  };
  syncCache.set(input.accountKey, { syncedAtMs: now(), lists });
  runtime.onMetric?.("sync_lists", "ok");
  return lists;
}
