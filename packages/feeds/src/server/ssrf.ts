import type { FeedSource } from "@shepherdjerred/feeds/shared/contract.ts";

function redactFallbackString(rawUrl: string): string {
  const withoutAuth = rawUrl.replace(/:\/\/[^/?#@]+@/u, "://");
  return withoutAuth.replace(/\?[^#]*/u, "?[REDACTED]");
}

export function redactUrlForDisplay(
  rawUrl: string,
  source: FeedSource,
): string {
  if (source !== "user") {
    return rawUrl;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return redactFallbackString(rawUrl);
  }
  const hasCredentials =
    parsed.username.length > 0 || parsed.password.length > 0;
  const hasSearch = parsed.search.length > 0;
  if (!hasCredentials && !hasSearch) {
    return rawUrl;
  }
  return `${parsed.origin}${parsed.pathname}${hasSearch ? "?[REDACTED]" : ""}${parsed.hash}`;
}

function sanitizeParsedUrlSecrets(
  message: string,
  rawUrl: string,
  parsed: URL,
): string {
  let sanitized = message;
  const hasSecrets =
    parsed.search.length > 0 ||
    parsed.username.length > 0 ||
    parsed.password.length > 0;
  if (hasSecrets) {
    const redacted = redactUrlForDisplay(rawUrl, "user");
    sanitized = sanitized.replaceAll(rawUrl, redacted);
    sanitized = sanitized.replaceAll(parsed.toString(), redacted);
  }
  if (parsed.search.length > 0) {
    sanitized = sanitized.replaceAll(parsed.search, "?[REDACTED]");
    const rawQuery = parsed.search.slice(1);
    if (rawQuery.length > 0) {
      sanitized = sanitized.replaceAll(rawQuery, "[REDACTED]");
    }
  }
  if (parsed.password.length > 0) {
    sanitized = sanitized.replaceAll(
      `${parsed.username}:${parsed.password}`,
      "[REDACTED]",
    );
    sanitized = sanitized.replaceAll(parsed.password, "[REDACTED]");
  }
  return sanitized;
}

export function sanitizeErrorMessage(message: string, rawUrl: string): string {
  try {
    return sanitizeParsedUrlSecrets(message, rawUrl, new URL(rawUrl));
  } catch {
    const queryStart = rawUrl.indexOf("?");
    if (queryStart === -1) {
      return message;
    }
    const hashStart = rawUrl.indexOf("#", queryStart);
    const rawQuery =
      hashStart === -1
        ? rawUrl.slice(queryStart + 1)
        : rawUrl.slice(queryStart + 1, hashStart);
    const next = message.replaceAll(rawUrl, redactFallbackString(rawUrl));
    return rawQuery.length > 0
      ? next
          .replaceAll(`?${rawQuery}`, "?[REDACTED]")
          .replaceAll(rawQuery, "[REDACTED]")
      : next;
  }
}
