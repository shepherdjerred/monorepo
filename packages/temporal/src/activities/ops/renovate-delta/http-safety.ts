import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";

export const DEFAULT_MAX_TEXT_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const USER_AGENT = "shepherdjerred-temporal-renovate-delta/2.0";

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".local",
  ".internal",
  ".localhost",
  ".ts.net",
  ".svc",
  ".cluster.local",
] as const;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "0.0.0.0",
]);

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (match === null) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (a > 255 || b > 255 || Number(match[3]) > 255 || Number(match[4]) > 255) {
    return true;
  }
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isBlockedIpLiteral(hostname: string): boolean {
  const lower = hostname.toLowerCase().replaceAll(/^\[|\]$/gu, "");
  if (isPrivateIpv4(lower)) return true;
  if (lower.includes(":")) {
    return (
      lower === "::1" ||
      lower === "::" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      /^fe[89ab][0-9a-f]:/u.test(lower) ||
      lower.startsWith("::ffff:")
    );
  }
  return false;
}

/**
 * Validate a public HTTPS URL suitable for outbound fetches from Temporal workers.
 * Rejects non-HTTPS schemes, embedded credentials, non-standard ports, localhost,
 * tailnet/cluster/internal suffixes, and private/loopback/link-local IP literals.
 */
export function sanitizePublicHttpsUrl(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "" || !URL.canParse(trimmed)) return undefined;
  const url = new URL(trimmed);
  if (url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.port !== "" && url.port !== "443") return undefined;
  const host = url.hostname.toLowerCase();
  if (host === "" || BLOCKED_HOSTNAMES.has(host)) return undefined;
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return undefined;
  }
  if (isBlockedIpLiteral(host)) return undefined;
  return url.href;
}

/** Normalize a research citation for comparison before validating public HTTPS. */
export function normalizeSourceUrl(url: string): string | undefined {
  const trimmed = url.trim();
  if (trimmed === "" || !URL.canParse(trimmed)) return undefined;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }
  const params = [...parsed.searchParams]
    .filter(([key]) => !key.toLowerCase().startsWith("utm_"))
    .toSorted(([left], [right]) => left.localeCompare(right));
  const query = new URLSearchParams(params).toString();
  const path = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.hostname.toLowerCase()}${path}${query === "" ? "" : `?${query}`}`;
}

export function normalizedSourceUrls(urls: readonly string[]): Set<string> {
  return new Set(
    urls
      .map((url) => normalizeSourceUrl(url))
      .filter((url) => url !== undefined),
  );
}

function discourseTopicScope(
  hostname: string,
  segments: readonly string[],
): string | undefined {
  if (segments[0] !== "t") return undefined;
  const first = segments[1] ?? "";
  const second = segments[2] ?? "";
  const topicId = /^\d+$/u.test(first)
    ? first
    : /^\d+$/u.test(second)
      ? second
      : undefined;
  return topicId === undefined
    ? undefined
    : `discourse:${hostname}/t/${topicId}`;
}

function groundedScopeKey(normUrl: string): string | undefined {
  try {
    const parsed = new URL(`https://${normUrl}`);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (parsed.hostname === "github.com" && segments.length >= 2) {
      return `github:${(segments[0] ?? "").toLowerCase()}/${(segments[1] ?? "").toLowerCase()}`;
    }
    if (parsed.hostname === "docs.rs") {
      const crateName = segments[0] === "crate" ? segments[1] : segments[0];
      if (crateName !== undefined && crateName !== "") {
        return `crate:${crateName.toLowerCase()}`;
      }
    }
    if (
      parsed.hostname === "crates.io" &&
      segments[0] === "crates" &&
      segments[1] !== undefined
    ) {
      return `crate:${segments[1].toLowerCase()}`;
    }
    return discourseTopicScope(parsed.hostname, segments);
  } catch {
    return undefined;
  }
}

export function isGroundedSourceUrl(
  norm: string,
  groundedUrls: ReadonlySet<string>,
): boolean {
  if (groundedUrls.has(norm)) return true;
  const scope = groundedScopeKey(norm);
  if (scope === undefined) return false;
  for (const candidate of groundedUrls) {
    if (groundedScopeKey(candidate) === scope) return true;
  }
  return false;
}

export function collectPublicHttpsUrls(
  value: unknown,
  out: Set<string>,
  depth = 0,
): void {
  if (value === null || value === undefined || depth > 5) return;
  if (typeof value === "string") {
    const safe = sanitizePublicHttpsUrl(value);
    if (safe !== undefined) out.add(safe);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectPublicHttpsUrls(entry, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (
        key === "url" ||
        key === "sources" ||
        key === "action" ||
        key === "output" ||
        key === "result"
      ) {
        collectPublicHttpsUrls(entry, out, depth + 1);
      }
    }
  }
}

export type PublicTextFetchResult =
  | {
      readonly ok: true;
      readonly url: string;
      readonly finalUrl: string;
      readonly status: number;
      readonly contentType: string;
      readonly text: string;
    }
  | {
      readonly ok: false;
      readonly url: string;
      readonly status?: number;
      readonly reason: string;
    };

function isReadableContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower === "" ||
    lower.includes("text/") ||
    lower.includes("application/json") ||
    lower.includes("application/xml") ||
    lower.includes("application/xhtml") ||
    lower.includes("application/rss") ||
    lower.includes("application/atom")
  );
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (received < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) continue;
      const remaining = maxBytes - received;
      if (chunk.byteLength > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        received += remaining;
        break;
      }
      chunks.push(chunk);
      received += chunk.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => false);
  }
  const combined = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

/**
 * Fetch a public HTTPS URL safely with bounded size, timeout, and redirect re-validation.
 */
export async function fetchPublicHttpsText(input: {
  readonly url: string;
  readonly fetchImpl?: Fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly accept?: string;
  readonly signal?: AbortSignal;
}): Promise<PublicTextFetchResult> {
  const safeUrl = sanitizePublicHttpsUrl(input.url);
  if (safeUrl === undefined) {
    return {
      ok: false,
      url: input.url,
      reason: "URL rejected by public HTTPS safety policy",
    };
  }
  const timeout = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal =
    input.signal === undefined
      ? timeout
      : AbortSignal.any([timeout, input.signal]);
  try {
    const response = await (input.fetchImpl ?? fetch)(safeUrl, {
      redirect: "follow",
      headers: {
        Accept:
          input.accept ??
          "text/markdown, text/plain, text/html;q=0.9, application/xml;q=0.8",
        "User-Agent": USER_AGENT,
      },
      signal,
    });
    const finalUrl = response.url === "" ? safeUrl : response.url;
    if (sanitizePublicHttpsUrl(finalUrl) === undefined) {
      await response.body?.cancel();
      return {
        ok: false,
        url: safeUrl,
        status: response.status,
        reason: "Redirect target rejected by public HTTPS safety policy",
      };
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return {
        ok: false,
        url: safeUrl,
        status: response.status,
        reason: `HTTP ${String(response.status)}`,
      };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!isReadableContentType(contentType)) {
      await response.body?.cancel();
      return {
        ok: false,
        url: safeUrl,
        status: response.status,
        reason: `Unsupported content-type: ${contentType}`,
      };
    }
    const text = await readBoundedText(
      response,
      input.maxBytes ?? DEFAULT_MAX_TEXT_BYTES,
    );
    return {
      ok: true,
      url: safeUrl,
      finalUrl,
      status: response.status,
      contentType,
      text,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      url: safeUrl,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

function decodeHtmlEntities(text: string): string {
  return text
    .replaceAll(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/giu, (match) => {
      return HTML_ENTITY_MAP[match.toLowerCase()] ?? match;
    })
    .replaceAll(/&#(\d+);/gu, (_, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n >= 32 && n <= 0x10_ff_ff
        ? String.fromCodePoint(n)
        : " ";
    });
}

/**
 * Convert HTML to readable plain text by stripping scripts, styles, navigation
 * chrome, and tags while preserving paragraph/heading line breaks.
 */
export function extractReadableTextFromHtml(html: string): string {
  const withoutChrome = html
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/giu, "\n")
    .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/giu, "\n")
    .replaceAll(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/giu, "\n")
    .replaceAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/giu, "\n")
    .replaceAll(/<nav\b[^>]*>[\s\S]*?<\/nav>/giu, "\n")
    .replaceAll(/<footer\b[^>]*>[\s\S]*?<\/footer>/giu, "\n")
    .replaceAll(/<!--[\s\S]*?-->/gu, " ");
  const withBreaks = withoutChrome
    .replaceAll(
      /<\/(?:h[1-6]|p|div|li|tr|section|article|blockquote|pre)>/giu,
      "\n",
    )
    .replaceAll(/<br\s*\/?>/giu, "\n")
    .replaceAll(/<li\b[^>]*>/giu, "\n- ")
    .replaceAll(/<[^>]+>/gu, " ");
  return decodeHtmlEntities(withBreaks)
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .replaceAll(/[ \t]{2,}/gu, " ")
    .trim();
}

export function extractReadableBody(text: string, contentType: string): string {
  const lower = contentType.toLowerCase();
  if (lower.includes("html") || /^\s*<!doctype\s+html|<html\b/iu.test(text)) {
    return extractReadableTextFromHtml(text);
  }
  return text.trim();
}
