import { Parser } from "htmlparser2";
import { parseHnRelativeUrl } from "./html-parser-forms.ts";

const USERNAME_PATTERN = /^[\w-]{1,64}$/u;

export type HnPageErrorKind =
  | "bad_login"
  | "session_expired"
  | "captcha"
  | "rate_limited";

function findMatchingAnchorHref(
  html: string,
  predicate: (url: URL, attrs: Record<string, string>) => boolean,
): string | null {
  let matched: string | null = null;
  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        if (matched !== null || rawName.toLowerCase() !== "a") {
          return;
        }
        const href = attrs["href"];
        const url = parseHnRelativeUrl(href);
        if (url !== null && href !== undefined && predicate(url, attrs)) {
          matched = href.trim();
        }
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return matched;
}

function hasNonEmptyParam(url: URL, key: string): boolean {
  const val = url.searchParams.get(key);
  return val !== null && val.length > 0;
}

export function extractVoteLink(
  html: string,
  itemId: number,
  direction: "up" | "down" | "un",
): string | null {
  const expectedId = String(itemId);
  return findMatchingAnchorHref(html, (url) => {
    if (url.pathname !== "/vote") return false;
    if (url.searchParams.get("id") !== expectedId) return false;
    if (url.searchParams.get("how") !== direction) return false;
    return hasNonEmptyParam(url, "auth");
  });
}

export function extractFlagLink(
  html: string,
  itemId: number,
  flagged: boolean,
): string | null {
  const expectedId = String(itemId);
  return findMatchingAnchorHref(html, (url) => {
    if (url.pathname !== "/flag") return false;
    if (url.searchParams.get("id") !== expectedId) return false;
    if (!hasNonEmptyParam(url, "auth")) return false;
    const isUnflag = url.searchParams.get("how") === "un";
    return flagged ? !isUnflag : isUnflag;
  });
}

export function extractVouchLink(html: string, itemId: number): string | null {
  const expectedId = String(itemId);
  return findMatchingAnchorHref(html, (url) => {
    if (url.pathname !== "/vouch") return false;
    if (url.searchParams.get("id") !== expectedId) return false;
    return hasNonEmptyParam(url, "auth");
  });
}

export function extractFaveLink(
  html: string,
  itemId: number,
  favorited: boolean,
): string | null {
  const expectedId = String(itemId);
  return findMatchingAnchorHref(html, (url) => {
    if (url.pathname !== "/fave") return false;
    if (url.searchParams.get("id") !== expectedId) return false;
    if (!hasNonEmptyParam(url, "auth")) return false;
    const isUnfave = url.searchParams.get("un") === "t";
    return favorited ? !isUnfave : isUnfave;
  });
}

export function extractHideLink(
  html: string,
  itemId: number,
  hidden: boolean,
): string | null {
  const expectedId = String(itemId);
  return findMatchingAnchorHref(html, (url) => {
    if (url.pathname !== "/hide") return false;
    if (url.searchParams.get("id") !== expectedId) return false;
    if (!hasNonEmptyParam(url, "auth")) return false;
    const isUnhide =
      url.searchParams.get("how") === "un" ||
      url.searchParams.get("un") === "t";
    return hidden ? !isUnhide : isUnhide;
  });
}

export function extractItemIdsFromList(html: string): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        if (rawName.toLowerCase() !== "tr") return;
        const classes = (attrs["class"] ?? "").split(/\s+/u);
        if (!classes.includes("athing")) return;
        const rawId = attrs["id"];
        if (rawId === undefined || !/^\d+$/u.test(rawId)) return;
        const id = Number.parseInt(rawId, 10);
        if (id > 0 && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return ids;
}

export function extractLoggedInUsername(
  html: string,
): { readonly username: string; readonly karma: number | null } | null {
  const state: {
    username: string | null;
    insideMeAnchor: boolean;
    anchorText: string;
    captureKarma: boolean;
    insideKarmaSpan: boolean;
    karmaSpanText: string;
    trailingText: string;
  } = {
    username: null,
    insideMeAnchor: false,
    anchorText: "",
    captureKarma: false,
    insideKarmaSpan: false,
    karmaSpanText: "",
    trailingText: "",
  };

  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        const tag = rawName.toLowerCase();
        if (tag === "span" && attrs["id"] === "karma") {
          state.insideKarmaSpan = true;
          state.captureKarma = false;
          return;
        }
        if (state.captureKarma) {
          state.captureKarma = false;
        }
        if (tag !== "a" || state.username !== null) {
          return;
        }
        if (attrs["id"] !== "me") {
          return;
        }
        state.insideMeAnchor = true;
        const url = parseHnRelativeUrl(attrs["href"]);
        const fromHref = url?.searchParams.get("id") ?? null;
        if (fromHref !== null && USERNAME_PATTERN.test(fromHref)) {
          state.username = fromHref;
        }
      },
      ontext(data) {
        if (state.insideMeAnchor) {
          state.anchorText += data;
          return;
        }
        if (state.insideKarmaSpan) {
          state.karmaSpanText += data;
          return;
        }
        if (state.captureKarma) {
          state.trailingText += data;
        }
      },
      onclosetag(rawName) {
        const tag = rawName.toLowerCase();
        if (tag === "span" && state.insideKarmaSpan) {
          state.insideKarmaSpan = false;
          return;
        }
        if (tag === "a" && state.insideMeAnchor) {
          state.insideMeAnchor = false;
          const trimmedText = state.anchorText.trim();
          if (state.username === null && USERNAME_PATTERN.test(trimmedText)) {
            state.username = trimmedText;
          }
          if (state.username !== null) {
            state.captureKarma = true;
          }
        }
      },
    },
    { decodeEntities: true },
  );

  parser.write(html);
  parser.end();

  if (state.username === null) {
    return null;
  }
  const spanMatch = /(-?\d+)/u.exec(state.karmaSpanText);
  const trailingMatch = /\((-?\d+)\)/u.exec(state.trailingText);
  const rawKarma = spanMatch?.[1] ?? trailingMatch?.[1];
  const karma = rawKarma === undefined ? null : Number.parseInt(rawKarma, 10);
  return { username: state.username, karma };
}

/**
 * HN escapes user text, so a literal tag can only come from HN itself. These
 * markers therefore hold on any page, whatever its stories or comments say.
 */
const CAPTCHA_WIDGET_PATTERN =
  /<(?:div|script|iframe)\s[^>]*(?:g-recaptcha|h-captcha|recaptcha\/|hcaptcha\.com)/iu;
const CONTENT_ROW_PATTERN = /<tr\s(?:[^>]*\s)?class=["']?athing\b/iu;

const CAPTCHA_PATTERNS = [
  "g-recaptcha",
  "h-captcha",
  "recaptcha",
  "captcha",
  "verify you are human",
  "validation required",
];

const RATE_LIMIT_PATTERNS = [
  "sorry, we're not able to serve your requests this quickly",
  "you're posting too fast",
  "you're submitting too fast",
  "too fast",
  "slow down",
  "rate limit",
];

const SESSION_EXPIRED_PATTERNS = [
  "you have to be logged in",
  "must be logged in",
  "login to vote",
  "login to comment",
  "can't make that request",
  "unknown or expired link",
];

const ACTION_REJECTED_PATTERNS = [
  "can't be edited",
  "cannot be edited",
  "can't edit",
  "can't be deleted",
  "cannot be deleted",
  "can't delete",
  "can't make that vote",
  "already submitted",
  "please try again",
  "must be logged in",
  "you need more karma",
  "no such item",
];

export function detectHnWriteRejection(html: string): string | null {
  if (CONTENT_ROW_PATTERN.test(html)) return null;
  const lower = html.toLowerCase();
  for (const pattern of ACTION_REJECTED_PATTERNS) {
    if (lower.includes(pattern)) {
      return pattern;
    }
  }
  return null;
}

export function detectHnPageError(
  html: string,
  status: number,
): HnPageErrorKind | null {
  if (CAPTCHA_WIDGET_PATTERN.test(html)) return "captcha";
  if (status === 429 || status === 403) return "rate_limited";
  // Pages listing stories or comments carry user-authored text, where phrases
  // like "slow down" are ordinary discussion rather than an HN notice.
  const isContentPage = CONTENT_ROW_PATTERN.test(html);
  const lower = isContentPage ? "" : html.toLowerCase();
  if (CAPTCHA_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return "captcha";
  }
  if (RATE_LIMIT_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return "rate_limited";
  }
  if (lower.includes("bad login")) {
    return "bad_login";
  }
  if (SESSION_EXPIRED_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return "session_expired";
  }
  return null;
}

function readSetCookieHeaders(headers: Headers): string[] {
  const list = headers.getSetCookie();
  if (list.length > 0) {
    return list;
  }
  const single = headers.get("set-cookie");
  return single === null || single.length === 0 ? [] : [single];
}

function parseUserCookiePair(
  rawHeader: string,
): { readonly username: string; readonly cookie: string } | null {
  const parts = rawHeader.split(";").map((part) => part.trim());
  const first = parts[0] ?? "";
  const eqIdx = first.indexOf("=");
  if (eqIdx === -1) return null;
  const cookieName = first.slice(0, eqIdx).trim().toLowerCase();
  if (cookieName !== "user") return null;

  const isExpired = parts.some((part) => /^max-age\s*=\s*0$/iu.test(part));
  if (isExpired) return null;

  const cookieValue = first.slice(eqIdx + 1).trim();
  if (
    cookieValue.length === 0 ||
    cookieValue.toLowerCase() === "deleted" ||
    /[\r\n;]/u.test(cookieValue)
  ) {
    return null;
  }
  const ampIdx = cookieValue.indexOf("&");
  if (ampIdx <= 0) return null;
  const username = cookieValue.slice(0, ampIdx);
  const token = cookieValue.slice(ampIdx + 1);
  if (!USERNAME_PATTERN.test(username) || token.length === 0) {
    return null;
  }
  return { username, cookie: cookieValue };
}

export function extractUserCookieFromSetCookie(
  headers: Headers,
): { readonly username: string; readonly cookie: string } | null {
  for (const header of readSetCookieHeaders(headers)) {
    const parsed = parseUserCookiePair(header);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}
