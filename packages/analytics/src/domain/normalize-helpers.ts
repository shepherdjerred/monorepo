import { stripControlChars } from "./geoip.ts";

export const MAX_PROPERTY_KEYS = 64;
export const MAX_PROPERTY_KEY_LENGTH = 64;
export const MAX_PROPERTY_STRING_LENGTH = 1024;
export const MAX_PROPERTY_DEPTH = 2;
export const MAX_SELECTOR_LENGTH = 256;

const FORBIDDEN_FRICTION_KEYS = new Set([
  "text",
  "innertext",
  "textcontent",
  "href",
  "label",
  "arialabel",
  "aria_label",
  "value",
  "title",
  "element_text",
  "el_text",
  "outerhtml",
  "innerhtml",
]);

const DEV_HOST_PATTERNS: readonly RegExp[] = [
  /^localhost$/iu,
  /^127\.\d+\.\d+\.\d+$/u,
  /^0\.0\.0\.0$/u,
  /^\[::1\]$/u,
  /^::1$/u,
  /\.local$/iu,
  /\.localhost$/iu,
  /\.test$/iu,
];

export function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function firstString(values: readonly unknown[]): string | null {
  for (const value of values) {
    const str = readString(value);
    if (str !== null) return str;
  }
  return null;
}

export function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function firstNumber(values: readonly unknown[]): number | null {
  for (const value of values) {
    const num = readNumber(value);
    if (num !== null) return num;
  }
  return null;
}

export function firstInt(values: readonly unknown[]): number | null {
  const num = firstNumber(values);
  return num === null ? null : Math.round(num);
}

export function readBoolean(value: unknown): boolean {
  return value === true || value === "true";
}

export function readRecord(value: unknown): Record<string, unknown> {
  return typeof value !== "object" || value === null || Array.isArray(value)
    ? {}
    : Object.fromEntries(Object.entries(value));
}

export function parseTimestamp(
  raw: string | number | undefined,
  fallback: Date,
): Date {
  if (raw === undefined) return fallback;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    const parsed = new Date(ms);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed;
  }
  return fallback;
}

export function normalizeHostname(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (trimmed.includes("://")) {
    try {
      return new URL(trimmed).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  const withoutPort = trimmed.replace(/:\d+$/u, "");
  return withoutPort.length > 0 ? withoutPort : null;
}

export function extractReferrerDomain(
  rawReferrer: string | null | undefined,
  rawDomain: string | null | undefined,
): string | null {
  const candidate = readString(rawDomain) ?? readString(rawReferrer);
  if (candidate === null || candidate === "$direct") return null;
  if (candidate.includes("://")) {
    try {
      const hostname = new URL(candidate).hostname.toLowerCase();
      return hostname.length > 0 ? hostname : null;
    } catch {
      return null;
    }
  }
  const lowered = candidate.toLowerCase();
  return lowered === "$direct" ? null : lowered.slice(0, 255);
}

/**
 * Normalizes a stored or incoming referrer domain for read-time matching:
 * trims whitespace, lowercases, drops `$direct`, strips trailing `:port`,
 * and strips a leading `www.` prefix.
 */
export function normalizeReferrerDomain(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed === "$direct") return null;
  const withoutPort = trimmed.replace(/:\d+$/u, "");
  const withoutWww = withoutPort.startsWith("www.")
    ? withoutPort.slice(4)
    : withoutPort;
  return withoutWww.length > 0 ? withoutWww : null;
}

export function isDevHostname(hostname: string): boolean {
  return DEV_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
}

export function sanitizePathname(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.includes("://")) {
    try {
      return new URL(trimmed).pathname.slice(0, 2048);
    } catch {
      return trimmed.slice(0, 2048);
    }
  }
  return trimmed.slice(0, 2048);
}

function sanitizeArray(items: readonly unknown[], depth: number): unknown[] {
  const result: unknown[] = [];
  for (const item of items.slice(0, 32)) {
    const cleaned = sanitizeValue(item, depth + 1);
    if (cleaned !== undefined) result.push(cleaned);
  }
  return result;
}

function sanitizeObject(obj: object, depth: number): Record<string, unknown> {
  const nested: Record<string, unknown> = {};
  let count = 0;
  for (const [key, val] of Object.entries(obj)) {
    if (count >= MAX_PROPERTY_KEYS) break;
    const safeKey = key.slice(0, MAX_PROPERTY_KEY_LENGTH);
    if (safeKey.length === 0) continue;
    const cleaned = sanitizeValue(val, depth + 1);
    if (cleaned !== undefined) {
      nested[safeKey] = cleaned;
      count += 1;
    }
  }
  return nested;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    return value.slice(0, MAX_PROPERTY_STRING_LENGTH);
  }
  if (depth >= MAX_PROPERTY_DEPTH) return undefined;
  if (Array.isArray(value)) return sanitizeArray(value, depth);
  if (typeof value === "object") return sanitizeObject(value, depth);
  return undefined;
}

function sanitizeSingleProperty(
  key: string,
  rawValue: unknown,
  isFrictionEvent: boolean,
): unknown {
  if (isFrictionEvent && FORBIDDEN_FRICTION_KEYS.has(key.toLowerCase())) {
    return undefined;
  }
  if (key === "selector" && isFrictionEvent) {
    const rawSelector = readString(rawValue);
    return rawSelector === null
      ? undefined
      : stripControlChars(rawSelector).slice(0, MAX_SELECTOR_LENGTH);
  }
  return sanitizeValue(rawValue, 0);
}

export function sanitizeProperties(
  raw: Record<string, unknown>,
  options: { readonly isFrictionEvent?: boolean } = {},
): Record<string, unknown> {
  const isFriction = options.isFrictionEvent === true;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    if (count >= MAX_PROPERTY_KEYS) break;
    const key = rawKey.slice(0, MAX_PROPERTY_KEY_LENGTH);
    if (key.length === 0) continue;
    const cleaned = sanitizeSingleProperty(key, rawValue, isFriction);
    if (cleaned !== undefined) {
      out[key] = cleaned;
      count += 1;
    }
  }
  return out;
}

const SCOUT_EVENT_PREFIXES = [
  "guild_",
  "discord_",
  "voice_",
  "hall_",
  "challenge_",
  "duel_",
  "core_output_",
  "first_",
];

export function inferStage(
  rawStage: string | null,
  host: string | null,
): string {
  if (rawStage !== null) {
    const lower = rawStage.toLowerCase();
    if (lower === "production") return "prod";
    if (lower === "development") return "dev";
    return lower.slice(0, 32);
  }
  return host?.startsWith("beta.") === true ? "beta" : "prod";
}

export function inferSource(
  explicitSource: string | null,
  event: string,
  props: Record<string, unknown>,
  defaultSource: string,
): string {
  if (explicitSource !== null) return explicitSource.toLowerCase().slice(0, 32);
  if (event.startsWith("storm_") && readString(props["mode"]) !== null) {
    return "minecraft";
  }
  if (readString(props["guild_id"]) !== null && !event.startsWith("$")) {
    return "discord";
  }
  return defaultSource;
}

export function inferSiteKey(options: {
  readonly explicitSiteKey: string | null;
  readonly host: string | null;
  readonly hostToSiteKey?: ReadonlyMap<string, string> | undefined;
  readonly defaultSiteKey?: string | undefined;
  readonly event: string;
  readonly props: Record<string, unknown>;
}): string {
  if (options.explicitSiteKey !== null) {
    return options.explicitSiteKey.slice(0, 64);
  }
  if (options.host !== null && options.hostToSiteKey !== undefined) {
    const mapped = options.hostToSiteKey.get(options.host);
    if (mapped !== undefined) return mapped;
  }
  if (
    readString(options.props["app"]) === "streambot" ||
    options.event.startsWith("streambot_")
  ) {
    return "streambot";
  }
  if (options.event.startsWith("storm_")) return "ts-mc";
  if (SCOUT_EVENT_PREFIXES.some((prefix) => options.event.startsWith(prefix))) {
    return "scout-prod";
  }
  return options.defaultSiteKey ?? "unknown";
}

export function checkHostAllowed(options: {
  readonly source: string;
  readonly stage: string;
  readonly host: string | null;
  readonly allowedHosts?: ReadonlySet<string> | undefined;
}): "dev_host_in_prod" | "disallowed_host" | null {
  if (options.source !== "web" || options.stage !== "prod") return null;
  if (options.host === null) return null;
  if (isDevHostname(options.host)) return "dev_host_in_prod";
  if (
    options.allowedHosts !== undefined &&
    !options.allowedHosts.has(options.host)
  ) {
    return "disallowed_host";
  }
  return null;
}
