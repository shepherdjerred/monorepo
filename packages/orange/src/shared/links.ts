import type { XMirrorPreference } from "./categories.ts";
import type { ArchiveProvider } from "./types.ts";

export function extractDomain(
  rawUrl: string | null | undefined,
): string | null {
  if (rawUrl === null || rawUrl === undefined || rawUrl.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (host === "github.com" || host === "twitter.com" || host === "x.com") {
      const seg = parsed.pathname.split("/").find((part) => part.length > 0);
      return seg === undefined ? host : `${host}/${seg}`;
    }
    return host;
  } catch {
    return null;
  }
}

export function buildArchiveUrl(
  url: string,
  provider: ArchiveProvider,
): string | null {
  if (provider === "none") return null;
  if (provider === "wayback") {
    return `https://web.archive.org/web/*/${encodeURI(url)}`;
  }
  return `https://archive.today/newest/${encodeURIComponent(url)}`;
}

export function hnItemUrl(itemId: number): string {
  return `https://news.ycombinator.com/item?id=${String(itemId)}`;
}

export function hnReplyUrl(itemId: number): string {
  return `https://news.ycombinator.com/reply?id=${String(itemId)}`;
}

export function hnUserUrl(username: string): string {
  return `https://news.ycombinator.com/user?id=${encodeURIComponent(username)}`;
}

export function rewriteXUrl(
  rawUrl: string,
  preference: XMirrorPreference,
): string {
  if (preference === "original") return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (
      host !== "x.com" &&
      host !== "twitter.com" &&
      host !== "mobile.twitter.com"
    ) {
      return rawUrl;
    }
    // Legacy "xcancel" preferences fall back to fxtwitter.com while XCancel is suspended.
    parsed.hostname =
      preference === "vxtwitter" ? "vxtwitter.com" : "fxtwitter.com";
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function isXStatusUrl(rawUrl: string | null | undefined): boolean {
  if (rawUrl === null || rawUrl === undefined) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (
      host !== "x.com" &&
      host !== "twitter.com" &&
      host !== "mobile.twitter.com"
    ) {
      return false;
    }
    return /^\/[^/]+\/status\/\d+/u.test(parsed.pathname);
  } catch {
    return false;
  }
}
