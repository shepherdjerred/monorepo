import { lookup as dnsLookup } from "node:dns/promises";
import {
  isForbiddenHostname,
  isIpLiteralHost,
  isPrivateOrReservedIp,
  stripBracketsAndZone,
} from "./ssrf-ip.ts";
import { cancelQuietly, readResponseStreamBounded } from "./ssrf-stream.ts";

export {
  isForbiddenHostname,
  isPrivateOrReservedIp,
  resolveNormalizedIp,
  type NormalizedIpEndpoint,
} from "./ssrf-ip.ts";

export {
  readResponseStreamBounded,
  type ReadResponseStreamOptions,
} from "./ssrf-stream.ts";

/**
 * Thrown when an outbound URL, resolved IP address, or redirect target violates
 * the SSRF protection policy.
 */
export class SsrfBlockedError extends Error {
  override readonly name = "SsrfBlockedError";
}

export type HostLookupFn = (hostname: string) => Promise<readonly string[]>;

export type SafeFetchFn = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export type ValidatePublicUrlOptions = {
  readonly allowedProtocols?: readonly ("http:" | "https:")[] | undefined;
  readonly allowCredentials?: boolean | undefined;
  readonly allowNonDefaultPorts?: boolean | undefined;
  readonly upgradeHttpToHttps?: boolean | undefined;
  readonly extraBlockedSuffixes?: readonly string[] | undefined;
};

export type SafeFetchOptions = {
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly maxRedirects?: number | undefined;
  readonly onExceed?: "throw" | "truncate" | undefined;
  readonly stripNul?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly lookupHost?: HostLookupFn | undefined;
  readonly fetchImpl?: SafeFetchFn | undefined;
  readonly urlOptions?: ValidatePublicUrlOptions | undefined;
  readonly validateResponse?:
    | ((response: Response, finalUrl: string) => void | Promise<void>)
    | undefined;
};

export type SafeFetchResult = {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
  readonly finalUrl: string;
};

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

export type SsrfSafeFetchFn = (
  url: string,
  options?: SsrfFetchOptions,
) => Promise<SsrfFetchResult>;

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 15 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isDefaultPortForProtocol(protocol: string, port: string): boolean {
  if (port === "") return true;
  return protocol === "http:"
    ? port === "80"
    : protocol === "https:" && port === "443";
}

function parseUrlOrThrow(rawUrl: string): URL {
  try {
    return new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Invalid URL");
  }
}

function assertAllowedSchemeAndPort(
  parsed: URL,
  options: ValidatePublicUrlOptions | undefined,
): void {
  const allowedProtocols = options?.allowedProtocols ?? ["http:", "https:"];
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !allowedProtocols.includes(parsed.protocol)
  ) {
    throw new SsrfBlockedError(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (
    options?.allowCredentials !== true &&
    (parsed.username.length > 0 || parsed.password.length > 0)
  ) {
    throw new SsrfBlockedError("Embedded URL credentials are not allowed");
  }
  if (
    options?.allowNonDefaultPorts !== true &&
    !isDefaultPortForProtocol(parsed.protocol, parsed.port)
  ) {
    throw new SsrfBlockedError(
      `Non-default port is not allowed: ${parsed.port}`,
    );
  }
}

/**
 * Synchronously validate that a URL uses an allowed public HTTP(S) scheme,
 * does not target a forbidden hostname or private/reserved IP literal, and
 * respects credential/port policy. Throws `SsrfBlockedError` on violation.
 */
export function validatePublicUrl(
  rawUrl: string,
  options?: ValidatePublicUrlOptions,
): URL {
  const parsed = parseUrlOrThrow(rawUrl);
  assertAllowedSchemeAndPort(parsed, options);

  if (
    options?.upgradeHttpToHttps === true &&
    parsed.protocol === "http:" &&
    parsed.port === ""
  ) {
    parsed.protocol = "https:";
  }

  if (isForbiddenHostname(parsed.hostname, options?.extraBlockedSuffixes)) {
    throw new SsrfBlockedError(`Forbidden hostname: ${parsed.hostname}`);
  }

  if (isIpLiteralHost(parsed.hostname)) {
    const bare = stripBracketsAndZone(parsed.hostname);
    if (isPrivateOrReservedIp(bare)) {
      throw new SsrfBlockedError(
        `Blocked private or reserved IP literal: ${bare}`,
      );
    }
  }

  return parsed;
}

async function defaultLookupHost(hostname: string): Promise<readonly string[]> {
  const records = await dnsLookup(hostname, { all: true, order: "verbatim" });
  return records.map((record) => record.address);
}

/**
 * Validate a hostname's IP literal or DNS resolution results, throwing
 * `SsrfBlockedError` if resolution fails, returns no records, or returns any
 * private/reserved IP address.
 */
export async function assertPublicHostnameResolves(
  hostname: string,
  lookupHost: HostLookupFn = defaultLookupHost,
): Promise<void> {
  const bareHost = stripBracketsAndZone(hostname);
  if (isIpLiteralHost(hostname)) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new SsrfBlockedError(
        `Blocked private or reserved IP literal: ${bareHost}`,
      );
    }
    return;
  }

  const normalizedHost = hostname.toLowerCase().replaceAll(/\.+$/gu, "");
  let addresses: readonly string[];
  try {
    addresses = await lookupHost(normalizedHost);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "DNS failure";
    throw new SsrfBlockedError(
      `DNS lookup failed for ${normalizedHost}: ${reason}`,
    );
  }
  if (addresses.length === 0) {
    throw new SsrfBlockedError(
      `DNS lookup returned no records for ${normalizedHost}`,
    );
  }
  for (const address of addresses) {
    if (isPrivateOrReservedIp(address)) {
      throw new SsrfBlockedError(
        `Blocked private or reserved IP ${address} for ${normalizedHost}`,
      );
    }
  }
}

async function resolveNextRedirectUrl(
  response: Response,
  currentParsed: URL,
  hop: number,
  maxRedirects: number,
): Promise<string | undefined> {
  if (!REDIRECT_STATUSES.has(response.status)) return undefined;
  const location = response.headers.get("location");
  await cancelQuietly(response.body?.cancel());
  if (location === null || location.trim().length === 0) return undefined;
  if (hop >= maxRedirects) {
    throw new SsrfBlockedError(
      `Exceeded maximum redirects (${String(maxRedirects)})`,
    );
  }
  try {
    return new URL(location, currentParsed).toString();
  } catch {
    throw new SsrfBlockedError("Invalid redirect Location URL");
  }
}

function createRequestSignal(
  abortController: AbortController,
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
): AbortSignal {
  const signals: AbortSignal[] = [
    abortController.signal,
    AbortSignal.timeout(timeoutMs),
  ];
  if (callerSignal !== undefined) signals.push(callerSignal);
  return AbortSignal.any(signals);
}

function resolveFetchConfig(options: SafeFetchOptions | undefined) {
  return {
    timeoutMs: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options?.maxBytes ?? DEFAULT_MAX_BYTES,
    maxRedirects: options?.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
    lookupHost: options?.lookupHost ?? defaultLookupHost,
    fetchImpl: options?.fetchImpl ?? fetch,
  };
}

async function finalizeSafeResponse(params: {
  readonly response: Response;
  readonly finalUrl: string;
  readonly maxBytes: number;
  readonly abortController: AbortController;
  readonly options: SafeFetchOptions | undefined;
}): Promise<SafeFetchResult> {
  const { response, finalUrl, maxBytes, abortController, options } = params;
  if (options?.validateResponse !== undefined) {
    try {
      await options.validateResponse(response, finalUrl);
    } catch (error) {
      await cancelQuietly(response.body?.cancel());
      throw error;
    }
  }
  const body = await readResponseStreamBounded(response, maxBytes, {
    abortController,
    onExceed: options?.onExceed,
    stripNul: options?.stripNul,
  });
  return {
    status: response.status,
    headers: response.headers,
    body,
    finalUrl,
  };
}

/**
 * SSRF-safe HTTP(S) GET fetcher with URL/protocol validation, DNS resolution
 * validation against private/reserved IPv4 & IPv6 ranges, manual per-hop
 * redirect re-validation, timeout enforcement, and bounded response reading.
 */
export async function safeFetch(
  url: string,
  options?: SafeFetchOptions,
): Promise<SafeFetchResult> {
  const config = resolveFetchConfig(options);
  const abortController = new AbortController();
  const signal = createRequestSignal(
    abortController,
    config.timeoutMs,
    options?.signal,
  );
  const headersOption =
    options?.headers === undefined ? {} : { headers: options.headers };

  let currentUrl = url;
  for (let hop = 0; ; hop += 1) {
    const parsed = validatePublicUrl(currentUrl, options?.urlOptions);
    await assertPublicHostnameResolves(parsed.hostname, config.lookupHost);

    const response = await config.fetchImpl(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      signal,
      ...headersOption,
    });
    const nextUrl = await resolveNextRedirectUrl(
      response,
      parsed,
      hop,
      config.maxRedirects,
    );
    if (nextUrl !== undefined) {
      currentUrl = nextUrl;
      continue;
    }

    return finalizeSafeResponse({
      response,
      finalUrl: parsed.toString(),
      maxBytes: config.maxBytes,
      abortController,
      options,
    });
  }
}
