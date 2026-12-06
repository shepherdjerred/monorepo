export type AnalyticsProperties = Record<string, unknown>;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type CaptureEventPayload = {
  readonly event: string;
  readonly distinct_id: string;
  readonly session_id?: string | undefined;
  readonly anon_distinct_id?: string | undefined;
  readonly timestamp: string;
  readonly insert_id: string;
  readonly properties?: AnalyticsProperties | undefined;
  readonly disable_geoip?: boolean | undefined;
};

export type CaptureBatchRequest = {
  readonly site_key: string;
  readonly token?: string | undefined;
  readonly sent_at: string;
  readonly batch: readonly CaptureEventPayload[];
};

export type CaptureTransport = "fetch" | "sendBeacon";

export type CaptureOptions = {
  readonly sendInstantly?: boolean | undefined;
  readonly transport?: CaptureTransport | undefined;
};

export type PageviewCaptureMode = boolean | "history_change";

export type AnalyticsBeforeSendEvent = {
  event: string;
  properties: AnalyticsProperties;
};

export type AnalyticsSiteInitOptions = {
  readonly siteKey: string;
  readonly writeToken: string;
  readonly ingestHost: string;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly capturePageview?: PageviewCaptureMode | undefined;
  readonly capturePageleave?: boolean | undefined;
  readonly captureWebVitals?: boolean | undefined;
  readonly captureFriction?: boolean | undefined;
  readonly optOutByDefault?: boolean | undefined;
  readonly respectDnt?: boolean | undefined;
  readonly respectGpc?: boolean | undefined;
  readonly flushAt?: number | undefined;
  readonly flushIntervalMs?: number | undefined;
  readonly sessionTimeoutMs?: number | undefined;
  readonly bootstrap?:
    | {
        readonly distinctId?: string | undefined;
        readonly isIdentified?: boolean | undefined;
      }
    | undefined;
  readonly initialProperties?: AnalyticsProperties | undefined;
  readonly beforeSend?:
    | ((
        event: AnalyticsBeforeSendEvent,
      ) => AnalyticsBeforeSendEvent | null | undefined)
    | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
};

export type PrivacySignals = {
  readonly doNotTrack?: unknown;
  readonly windowDoNotTrack?: unknown;
  readonly globalPrivacyControl?: unknown;
};

export type TrackingBlockOptions = {
  readonly respectDnt?: boolean | undefined;
  readonly respectGpc?: boolean | undefined;
};

export type UtmParams = {
  readonly utm_source?: string | undefined;
  readonly utm_medium?: string | undefined;
  readonly utm_campaign?: string | undefined;
  readonly utm_content?: string | undefined;
  readonly utm_term?: string | undefined;
};

const TAILNET_HOST_PATTERN = /(?:^|\.)tailnet-[a-z0-9-]+\.ts\.net$/iu;
const BLOCKED_DEFAULT_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
  "0.0.0.0",
]);

function isDntEnabled(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "yes";
}

/**
 * Returns true when browser privacy signals request no tracking via Do Not
 * Track (`"1"` or `"yes"`) or Global Privacy Control (`true`).
 */
export function isTrackingBlocked(
  signals: PrivacySignals,
  options: TrackingBlockOptions = {},
): boolean {
  const respectDnt = options.respectDnt ?? true;
  const respectGpc = options.respectGpc ?? true;

  return (
    (respectDnt &&
      (isDntEnabled(signals.doNotTrack) ||
        isDntEnabled(signals.windowDoNotTrack))) ||
    (respectGpc && signals.globalPrivacyControl === true)
  );
}

function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
}

function stripPort(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const closing = trimmed.indexOf("]");
    return closing === -1 ? trimmed : trimmed.slice(0, closing + 1);
  }
  const colonIndex = trimmed.indexOf(":");
  return colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex);
}

function isBlockedDefaultHostname(hostname: string): boolean {
  return (
    BLOCKED_DEFAULT_HOSTS.has(hostname) ||
    hostname.endsWith(".localhost") ||
    TAILNET_HOST_PATTERN.test(hostname)
  );
}

/**
 * Exact case-insensitive match against `allowedHosts` when provided.
 * When `allowedHosts` is omitted, rejects `localhost`, `127.0.0.1`, `[::1]`,
 * and `*.tailnet-*.ts.net` unless explicitly allowed.
 */
export function isAllowedHostname(
  hostname: string,
  allowedHosts?: readonly string[],
): boolean {
  const normalized = normalizeHostname(hostname);
  if (normalized.length === 0) {
    return false;
  }
  return allowedHosts === undefined
    ? !isBlockedDefaultHostname(normalized)
    : allowedHosts.some((allowed) => normalizeHostname(allowed) === normalized);
}

/**
 * Extracts the external referring hostname from `document.referrer`, returning
 * `undefined` when empty, invalid, non-HTTP(S), or same-host as `currentHost`.
 */
export function extractReferrerDomain(
  referrer: string,
  currentHost?: string,
): string | undefined {
  const trimmed = referrer.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  const refHost = normalizeHostname(parsed.hostname);
  if (refHost.length === 0) {
    return undefined;
  }
  if (currentHost !== undefined) {
    const normalizedCurrent = normalizeHostname(stripPort(currentHost));
    if (refHost === normalizedCurrent && normalizedCurrent.length > 0) {
      return undefined;
    }
  }
  return refHost;
}

const UTM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
] as const;

/** Extracts standard UTM parameters from a URL query string. */
export function extractUtmParams(search: string): UtmParams {
  if (search.trim().length === 0) {
    return {};
  }
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  const result: Record<string, string> = {};
  for (const key of UTM_KEYS) {
    const value = params.get(key);
    if (value !== null && value.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

/** Resolves an ingest host or URL to its `/v1/capture` endpoint. */
export function normalizeIngestEndpoint(ingestHost: string): string {
  const trimmed = ingestHost.trim().replace(/\/+$/u, "");
  return trimmed.endsWith("/v1/capture") ? trimmed : `${trimmed}/v1/capture`;
}

function randomHexSegment(): string {
  return Math.floor(Math.random() * 0x1_00_00)
    .toString(16)
    .padStart(4, "0");
}

/** Generates a random RFC 4122 v4 UUID using Web Crypto when available. */
export function generateUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
  }
  return `${randomHexSegment()}${randomHexSegment()}-${randomHexSegment()}-4${randomHexSegment().slice(1)}-8${randomHexSegment().slice(1)}-${randomHexSegment()}${randomHexSegment()}${randomHexSegment()}`;
}
