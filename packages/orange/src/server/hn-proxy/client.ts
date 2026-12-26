import {
  loginWithCookieAction,
  loginWithPasswordAction,
  performFormPostAction,
  performItemLinkAction,
  replyToItemAction,
  syncAccountListsAction,
  type SyncCacheEntry,
} from "./client-actions.ts";
import {
  HN_ORIGIN,
  parseItemIdFromLocation,
  type ProxyRuntime,
} from "./client-http.ts";
import {
  extractDeleteHmac,
  extractEditHmac,
  extractSubmitFnid,
} from "./html-parser-forms.ts";
import {
  extractFaveLink,
  extractFlagLink,
  extractHideLink,
  extractVoteLink,
  extractVouchLink,
} from "./html-parser.ts";
import { createHnProxyRateLimiter } from "./rate-limit.ts";
import type { HnProxy, HnSubmitInput } from "./types.ts";

export function createLiveHnProxy(options?: {
  readonly fetchImpl?: typeof fetch;
  readonly onMetric?: (action: string, outcome: string) => void;
  readonly now?: () => number;
}): HnProxy {
  const now = options?.now ?? (() => Date.now());
  const runtime: ProxyRuntime = {
    fetchImpl: options?.fetchImpl ?? fetch,
    onMetric: options?.onMetric,
    rateLimiter: createHnProxyRateLimiter({ now }),
  };
  const syncCache = new Map<string, SyncCacheEntry>();
  // Even a failed write may have reached HN, so the cached lists are stale
  // either way.
  const invalidatingSync = async (
    accountKey: string,
    write: Promise<void>,
  ): Promise<void> => {
    try {
      await write;
    } finally {
      syncCache.delete(accountKey);
    }
  };

  return {
    loginWithPassword: (username, password, clientIp) =>
      loginWithPasswordAction(runtime, username, password, clientIp),
    loginWithCookie: (rawCookie, clientIp) =>
      loginWithCookieAction(runtime, rawCookie, clientIp),
    vote: (accountKey, cookie, itemId, direction) =>
      invalidatingSync(
        accountKey,
        performItemLinkAction(runtime, {
          action: "vote",
          accountKey,
          cookie,
          itemId,
          extractLink: (html) => extractVoteLink(html, itemId, direction),
        }),
      ),
    flag: (accountKey, cookie, itemId, flagged) =>
      performItemLinkAction(runtime, {
        action: "flag",
        accountKey,
        cookie,
        itemId,
        extractLink: (html) => extractFlagLink(html, itemId, flagged),
      }),
    vouch: (accountKey, cookie, itemId) =>
      performItemLinkAction(runtime, {
        action: "vouch",
        accountKey,
        cookie,
        itemId,
        extractLink: (html) => extractVouchLink(html, itemId),
      }),
    favorite: (accountKey, cookie, itemId, favorited) =>
      invalidatingSync(
        accountKey,
        performItemLinkAction(runtime, {
          action: "favorite",
          accountKey,
          cookie,
          itemId,
          extractLink: (html) => extractFaveLink(html, itemId, favorited),
        }),
      ),
    hide: (accountKey, cookie, itemId, hidden) =>
      performItemLinkAction(runtime, {
        action: "hide",
        accountKey,
        cookie,
        itemId,
        extractLink: (html) => extractHideLink(html, itemId, hidden),
      }),
    reply: (accountKey, cookie, parentId, text) =>
      replyToItemAction(runtime, { accountKey, cookie, parentId, text }),
    editComment: async (accountKey, cookie, itemId, text) => {
      await performFormPostAction(runtime, {
        action: "edit_comment",
        accountKey,
        cookie,
        getPath: `edit?id=${String(itemId)}`,
        postPath: "xedit",
        fallbackUrl: `${HN_ORIGIN}/edit?id=${String(itemId)}`,
        buildBody: (html) => {
          const hmac = extractEditHmac(html, itemId);
          return hmac === null
            ? null
            : new URLSearchParams({ id: String(itemId), hmac, text });
        },
      });
    },
    editStory: async (accountKey, cookie, itemId, input) => {
      await performFormPostAction(runtime, {
        action: "edit_story",
        accountKey,
        cookie,
        getPath: `edit?id=${String(itemId)}`,
        postPath: "xedit",
        fallbackUrl: `${HN_ORIGIN}/edit?id=${String(itemId)}`,
        buildBody: (html) => {
          const hmac = extractEditHmac(html, itemId);
          if (hmac === null) return null;
          const body = new URLSearchParams({
            id: String(itemId),
            hmac,
            title: input.title,
          });
          if (input.text !== undefined) body.set("text", input.text);
          return body;
        },
      });
    },
    deleteComment: async (accountKey, cookie, itemId) => {
      await performFormPostAction(runtime, {
        action: "delete_comment",
        accountKey,
        cookie,
        getPath: `delete-confirm?id=${String(itemId)}`,
        postPath: "xdelete",
        fallbackUrl: `${HN_ORIGIN}/delete-confirm?id=${String(itemId)}`,
        buildBody: (html) => {
          const hmac = extractDeleteHmac(html, itemId);
          return hmac === null
            ? null
            : new URLSearchParams({ id: String(itemId), hmac, d: "Yes" });
        },
      });
    },
    submitStory: async (accountKey, cookie, input: HnSubmitInput) => {
      const outcome = await performFormPostAction(runtime, {
        action: "submit_story",
        accountKey,
        cookie,
        getPath: "submit",
        postPath: "r",
        fallbackUrl: `${HN_ORIGIN}/submit`,
        buildBody: (html) => {
          const tokens = extractSubmitFnid(html);
          return tokens === null
            ? null
            : new URLSearchParams({
                fnid: tokens.fnid,
                fnop: tokens.fnop,
                title: input.title,
                url: input.url ?? "",
                text: input.text ?? "",
              });
        },
      });
      return {
        itemId: parseItemIdFromLocation(outcome.headers.get("location")),
      };
    },
    syncAccountLists: (accountKey, cookie, username) =>
      syncAccountListsAction(
        { runtime, syncCache, now },
        { accountKey, cookie, username },
      ),
    isCircuitOpen: () => runtime.rateLimiter.isCircuitOpen(),
  };
}
