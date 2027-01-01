import { graphemePrefix, truncate } from "@shepherdjerred/text";
import type { ConsoleEntry, NetworkEntry, TraceBundle } from "./schemas.ts";

export const MAX_CONSOLE_ENTRIES = 500;
export const MAX_CONSOLE_TEXT_CHARS = 2048;
export const MAX_NETWORK_ENTRIES = 300;
export const MAX_RESPONSE_SNIPPET_CHARS = 2048;

const REDACTED = "[REDACTED]";

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-xsrf-token",
  "x-session-id",
  "x-tracker-actor",
  "x-agent-identity",
]);

const SENSITIVE_QUERY_PARAM =
  /(?:^|[_-])(?:token|key|secret|auth|pass|password|sig|signature|code|session|jwt|bearer|credential|apikey|access_token|refresh_token)(?:$|[_-])/iu;

const SECRET_TEXT_PATTERNS: readonly {
  readonly regex: RegExp;
  readonly replacement: string;
}[] = [
  {
    regex: /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/giu,
    replacement: `$1 ${REDACTED}`,
  },
  // JWTs (three base64url segments starting with eyJ)
  {
    regex: /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{6,}\b/gu,
    replacement: REDACTED,
  },
  // Common provider secret prefixes (GitHub, OpenAI/Anthropic/Stripe, AWS, 1Password)
  {
    regex:
      /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|sk|pk_live|sk_live|ops|xox[baprs])_[\w-]{10,}\b/gu,
    replacement: REDACTED,
  },
  {
    regex: /\bsk-[\w-]{16,}\b/gu,
    replacement: REDACTED,
  },
  {
    regex: /\bAKIA[0-9A-Z]{16}\b/gu,
    replacement: REDACTED,
  },
  // Inline key=value or JSON "key":"value" secret pairs in log strings
  {
    regex:
      /(["']?)\b(password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)\1\s*([:=])\s*(["']?)([^\s"',;}{]+)\4/giu,
    replacement: `$1$2$1$3$4${REDACTED}$4`,
  },
];

export function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const suffix = "… [truncated]";
  if (maxChars <= suffix.length) return graphemePrefix(value, maxChars);
  return truncate(value, maxChars, suffix);
}

export function redactText(
  value: string,
  maxChars: number = MAX_CONSOLE_TEXT_CHARS,
): string {
  let result = value;
  for (const pattern of SECRET_TEXT_PATTERNS) {
    result = result.replace(pattern.regex, pattern.replacement);
  }
  return truncateText(result, maxChars);
}

export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      parsed.username = REDACTED;
      parsed.password = REDACTED;
    }
    const keysToRedact: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_PARAM.test(key)) {
        keysToRedact.push(key);
      }
    }
    for (const key of keysToRedact) {
      parsed.searchParams.set(key, REDACTED);
    }
    return parsed.toString();
  } catch {
    return redactText(rawUrl, 2000);
  }
}

export function redactHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    clean[key] = SENSITIVE_HEADER_NAMES.has(key.toLowerCase())
      ? REDACTED
      : redactText(value, 512);
  }
  return clean;
}

export function redactConsoleEntry(entry: ConsoleEntry): ConsoleEntry {
  return {
    ...entry,
    message: redactText(entry.message, MAX_CONSOLE_TEXT_CHARS),
    ...(entry.stack === undefined
      ? {}
      : { stack: redactText(entry.stack, MAX_CONSOLE_TEXT_CHARS) }),
    ...(entry.source === undefined ? {} : { source: redactUrl(entry.source) }),
  };
}

export function redactNetworkEntry(entry: NetworkEntry): NetworkEntry {
  return {
    ...entry,
    url: redactUrl(entry.url),
    ...(entry.initiator === undefined
      ? {}
      : { initiator: redactUrl(entry.initiator) }),
    ...(entry.error === undefined
      ? {}
      : { error: redactText(entry.error, 512) }),
    ...(entry.responseSnippet === undefined
      ? {}
      : {
          responseSnippet: redactText(
            entry.responseSnippet,
            MAX_RESPONSE_SNIPPET_CHARS,
          ),
        }),
  };
}

function isMatchingNetworkPair(
  existing: NetworkEntry,
  candidate: NetworkEntry,
  candidateMs: number,
): boolean {
  if (existing.url !== candidate.url) return false;
  if (existing.failed !== candidate.failed) return false;
  if (
    existing.method !== "GET" &&
    candidate.method !== "GET" &&
    existing.method !== candidate.method
  ) {
    return false;
  }
  const existingMs = Date.parse(existing.timestamp);
  if (Number.isNaN(candidateMs) || Number.isNaN(existingMs)) return true;
  return Math.abs(existingMs - candidateMs) <= 3000;
}

function combineNetworkEntry(
  existing: NetworkEntry,
  candidate: NetworkEntry,
): NetworkEntry {
  return {
    ...existing,
    ...(existing.statusCode === null && candidate.statusCode !== null
      ? { statusCode: candidate.statusCode }
      : {}),
    ...(existing.statusText === undefined && candidate.statusText !== undefined
      ? { statusText: candidate.statusText }
      : {}),
    ...(existing.error === undefined && candidate.error !== undefined
      ? { error: candidate.error }
      : {}),
    ...(existing.responseSnippet === undefined &&
    candidate.responseSnippet !== undefined
      ? { responseSnippet: candidate.responseSnippet }
      : {}),
    failed: existing.failed || candidate.failed,
  };
}

/**
 * Merges passive `webRequest` entries with in-page failed `fetch`/`xhr`
 * entries and `performance` fallback entries, enriching matching requests
 * with their redacted error snippet instead of duplicating them.
 */
export function mergeNetworkEntries(
  primary: readonly NetworkEntry[],
  secondary: readonly NetworkEntry[],
): NetworkEntry[] {
  const merged = primary.map((entry) => redactNetworkEntry(entry));

  for (const rawCandidate of secondary) {
    const candidate = redactNetworkEntry(rawCandidate);
    const candidateMs = Date.parse(candidate.timestamp);
    const matchIndex = merged.findIndex((existing) =>
      isMatchingNetworkPair(existing, candidate, candidateMs),
    );
    const existing = matchIndex === -1 ? undefined : merged[matchIndex];
    if (existing === undefined) {
      merged.push(candidate);
    } else {
      merged[matchIndex] = combineNetworkEntry(existing, candidate);
    }
  }

  merged.sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  return merged.slice(-MAX_NETWORK_ENTRIES);
}

export function redactTraceBundle(bundle: TraceBundle): TraceBundle {
  return {
    ...bundle,
    page: {
      ...bundle.page,
      url: redactUrl(bundle.page.url),
      ...(bundle.page.clickedElement === undefined
        ? {}
        : {
            clickedElement: {
              ...bundle.page.clickedElement,
              ...(bundle.page.clickedElement.textSnippet === undefined
                ? {}
                : {
                    textSnippet: redactText(
                      bundle.page.clickedElement.textSnippet,
                      240,
                    ),
                  }),
            },
          }),
    },
    console: bundle.console
      .slice(-MAX_CONSOLE_ENTRIES)
      .map((entry) => redactConsoleEntry(entry)),
    network: bundle.network
      .slice(-MAX_NETWORK_ENTRIES)
      .map((entry) => redactNetworkEntry(entry)),
  };
}
