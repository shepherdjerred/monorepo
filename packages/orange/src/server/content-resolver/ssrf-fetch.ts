import { lookup as dnsLookup } from "node:dns/promises";
import {
  checkBlockedIpAddress,
  isBlockedHostname,
  isIpLiteralHost,
} from "./ip-checks.ts";

const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const USER_AGENT = "orange/0.1 (+https://orange.sjer.red)";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_EXACT_MIMES = new Set([
  "application/json",
  "application/xhtml+xml",
  "application/xml",
]);

export type DnsLookupEntry = {
  readonly address: string;
  readonly family?: number | undefined;
};

export type DnsLookupFn = (
  hostname: string,
) => Promise<readonly DnsLookupEntry[]>;

export type SsrfFetchOptions = {
  readonly lookup?: DnsLookupFn | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly maxRedirects?: number | undefined;
};

export type SsrfFetchResult = {
  readonly ok: boolean;
  readonly status: number;
  readonly finalUrl: string;
  readonly contentType: string | null;
  readonly body: string;
  readonly error?: string | undefined;
};

export type SafeFetchFn = (
  url: string,
  options?: SsrfFetchOptions,
) => Promise<SsrfFetchResult>;

export function isBlockedIpAddress(ip: string): boolean {
  return checkBlockedIpAddress(ip);
}

function defaultLookup(hostname: string): Promise<readonly DnsLookupEntry[]> {
  return dnsLookup(hostname, { all: true });
}

function isAllowedContentType(rawHeader: string | null): boolean {
  if (rawHeader === null || rawHeader.trim().length === 0) return false;
  const mime = (rawHeader.split(";")[0] ?? "").trim().toLowerCase();
  return mime.startsWith("text/") || ALLOWED_EXACT_MIMES.has(mime);
}

async function readBodyCapped(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let finished = false;
  try {
    while (totalBytes < maxBytes) {
      const step = await reader.read();
      if (step.done) {
        finished = true;
        break;
      }
      const remaining = maxBytes - totalBytes;
      if (step.value.byteLength > remaining) {
        chunks.push(step.value.subarray(0, remaining));
        totalBytes = maxBytes;
        break;
      }
      chunks.push(step.value);
      totalBytes += step.value.byteLength;
    }
  } finally {
    if (!finished) await reader.cancel();
    reader.releaseLock();
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // PostgreSQL text columns cannot store NUL.
  return new TextDecoder("utf-8").decode(combined).replaceAll("\0", "");
}

async function validateDnsRecords(
  host: string,
  lookup: DnsLookupFn,
): Promise<string | null> {
  let records: readonly DnsLookupEntry[];
  try {
    records = await lookup(host);
  } catch {
    return "DNS lookup failed";
  }
  if (records.length === 0) return "DNS lookup returned no addresses";
  const hasBlocked = records.some((record) =>
    checkBlockedIpAddress(record.address),
  );
  return hasBlocked ? "DNS resolved to blocked IP address" : null;
}

async function validateUrlTarget(
  rawUrl: string,
  lookup: DnsLookupFn,
): Promise<
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly error: string }
> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "Invalid URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `Disallowed scheme: ${parsed.protocol}` };
  }
  // Egress allows only port 443, so an http link is reachable only over TLS.
  if (parsed.protocol === "http:" && parsed.port === "") {
    parsed.protocol = "https:";
  }
  const host = parsed.hostname;
  if (host.length === 0 || isBlockedHostname(host)) {
    return { ok: false, error: "Blocked hostname" };
  }
  if (isIpLiteralHost(host)) {
    return checkBlockedIpAddress(host)
      ? { ok: false, error: "Blocked IP address" }
      : { ok: true, url: parsed };
  }
  const dnsError = await validateDnsRecords(host, lookup);
  if (dnsError !== null) return { ok: false, error: dnsError };
  return { ok: true, url: parsed };
}

function buildRequestHeaders(
  extra: Readonly<Record<string, string>> | undefined,
): Headers {
  const headers = new Headers({
    "User-Agent": USER_AGENT,
    Accept:
      "text/html, application/xhtml+xml, application/json, application/xml;q=0.9, text/plain;q=0.8",
  });
  if (extra !== undefined) {
    for (const [key, value] of Object.entries(extra)) {
      headers.set(key, value);
    }
  }
  return headers;
}

function failResult(
  finalUrl: string,
  error: string,
  status = 0,
  contentType: string | null = null,
): SsrfFetchResult {
  return { ok: false, status, finalUrl, contentType, body: "", error };
}

async function finalizeResponse(
  response: Response,
  finalUrl: string,
  maxBytes: number,
): Promise<SsrfFetchResult> {
  const contentType = response.headers.get("content-type");
  if (!isAllowedContentType(contentType)) {
    await response.body?.cancel();
    return failResult(
      finalUrl,
      `Unsupported content type: ${contentType ?? "unknown"}`,
      response.status,
      contentType,
    );
  }
  try {
    const body = await readBodyCapped(response, maxBytes);
    return {
      ok: response.ok,
      status: response.status,
      finalUrl,
      contentType,
      body,
    };
  } catch {
    return failResult(
      finalUrl,
      "Failed reading response body",
      response.status,
      contentType,
    );
  }
}

type HopOutcome =
  | { readonly kind: "redirect"; readonly nextUrl: string }
  | { readonly kind: "done"; readonly result: SsrfFetchResult };

async function executeHop(
  currentUrl: string,
  ctx: {
    readonly lookup: DnsLookupFn;
    readonly fetchImpl: typeof fetch;
    readonly headers: Headers;
    readonly deadline: number;
    readonly maxBytes: number;
    readonly canRedirect: boolean;
  },
): Promise<HopOutcome> {
  const validated = await validateUrlTarget(currentUrl, ctx.lookup);
  if (!validated.ok) {
    return { kind: "done", result: failResult(currentUrl, validated.error) };
  }
  const resolvedUrl = validated.url.href;
  const remainingMs = ctx.deadline - Date.now();
  if (remainingMs <= 0) {
    return {
      kind: "done",
      result: failResult(resolvedUrl, "Request timed out"),
    };
  }

  let response: Response;
  try {
    response = await ctx.fetchImpl(resolvedUrl, {
      method: "GET",
      headers: ctx.headers,
      redirect: "manual",
      signal: AbortSignal.timeout(remainingMs),
    });
  } catch {
    return { kind: "done", result: failResult(resolvedUrl, "Fetch failed") };
  }

  const location = response.headers.get("location");
  if (location !== null && REDIRECT_STATUSES.has(response.status)) {
    await response.body?.cancel();
    if (!ctx.canRedirect) {
      return {
        kind: "done",
        result: failResult(resolvedUrl, "Too many redirects", response.status),
      };
    }
    try {
      return { kind: "redirect", nextUrl: new URL(location, resolvedUrl).href };
    } catch {
      return {
        kind: "done",
        result: failResult(
          resolvedUrl,
          "Invalid redirect URL",
          response.status,
        ),
      };
    }
  }

  return {
    kind: "done",
    result: await finalizeResponse(response, resolvedUrl, ctx.maxBytes),
  };
}

export async function ssrfSafeFetch(
  url: string,
  options: SsrfFetchOptions = {},
): Promise<SsrfFetchResult> {
  const lookup = options.lookup ?? defaultLookup;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const headers = buildRequestHeaders(options.headers);
  const deadline = Date.now() + timeoutMs;

  let currentUrl = url;
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const hop = await executeHop(currentUrl, {
      lookup,
      fetchImpl,
      headers,
      deadline,
      maxBytes,
      canRedirect: redirects < maxRedirects,
    });
    if (hop.kind === "done") return hop.result;
    currentUrl = hop.nextUrl;
  }
  return failResult(currentUrl, "Too many redirects");
}
