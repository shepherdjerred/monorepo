import {
  isPrivateOrReservedIp,
  safeFetch,
  SsrfBlockedError,
  type SsrfFetchOptions,
  type SsrfFetchResult,
} from "@shepherdjerred/errors-config/ssrf";

const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const USER_AGENT = "orange/0.1 (+https://orange.sjer.red)";

const ALLOWED_EXACT_MIMES = new Set([
  "application/json",
  "application/xhtml+xml",
  "application/xml",
]);

export function isBlockedIpAddress(ip: string): boolean {
  return isPrivateOrReservedIp(ip);
}

class UnsupportedContentTypeError extends Error {
  readonly status: number;
  readonly finalUrl: string;
  readonly contentType: string | null;

  constructor(status: number, finalUrl: string, contentType: string | null) {
    super(`Unsupported content type: ${contentType ?? "unknown"}`);
    this.status = status;
    this.finalUrl = finalUrl;
    this.contentType = contentType;
  }
}

function isAllowedContentType(rawHeader: string | null): boolean {
  if (rawHeader === null || rawHeader.trim().length === 0) return false;
  const mime = (rawHeader.split(";")[0] ?? "").trim().toLowerCase();
  return mime.startsWith("text/") || ALLOWED_EXACT_MIMES.has(mime);
}

function buildRequestHeaders(
  extra: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return {
    "User-Agent": USER_AGENT,
    Accept:
      "text/html, application/xhtml+xml, application/json, application/xml;q=0.9, text/plain;q=0.8",
    ...extra,
  };
}

function formatSsrfError(error: SsrfBlockedError): string {
  if (error.message.startsWith("Exceeded maximum redirects")) {
    return "Too many redirects";
  }
  if (error.message.startsWith("Blocked private or reserved IP ")) {
    return "DNS resolved to blocked IP address";
  }
  return error.message;
}

export async function ssrfSafeFetch(
  url: string,
  options: SsrfFetchOptions = {},
): Promise<SsrfFetchResult> {
  const lookup = options.lookup;
  try {
    const result = await safeFetch(url, {
      headers: buildRequestHeaders(options.headers),
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
      onExceed: "truncate",
      stripNul: true,
      fetchImpl: options.fetchImpl,
      lookupHost:
        lookup === undefined
          ? undefined
          : async (hostname) => {
              const entries = await lookup(hostname);
              return entries.map((entry) => entry.address);
            },
      urlOptions: {
        upgradeHttpToHttps: true,
        allowNonDefaultPorts: true,
      },
      validateResponse(response, finalUrl) {
        const contentType = response.headers.get("content-type");
        if (!isAllowedContentType(contentType)) {
          throw new UnsupportedContentTypeError(
            response.status,
            finalUrl,
            contentType,
          );
        }
      },
    });
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      finalUrl: result.finalUrl,
      contentType: result.headers.get("content-type"),
      body: result.body,
    };
  } catch (error) {
    if (error instanceof UnsupportedContentTypeError) {
      return {
        ok: false,
        status: error.status,
        finalUrl: error.finalUrl,
        contentType: error.contentType,
        body: "",
        error: error.message,
      };
    }
    if (error instanceof SsrfBlockedError) {
      return {
        ok: false,
        status: 0,
        finalUrl: url,
        contentType: null,
        body: "",
        error: formatSsrfError(error),
      };
    }
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      contentType: null,
      body: "",
      error: "Fetch failed",
    };
  }
}
