import { isTrackingBlocked } from "@shepherdjerred/analytics-client/shared";
import { z } from "zod";

export const ENTRY_ATTRIBUTION_STORAGE_KEY = "scout_entry_attribution";
export const PRE_LOGIN_ANON_ID_STORAGE_KEY = "scout_pre_login_aid";
export const ENTRY_ATTRIBUTION_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_ATTRIBUTION_TOKEN_LENGTH = 64;
const MAX_REFERRER_DOMAIN_LENGTH = 100;
const ATTRIBUTION_TOKEN_REGEX = /^[a-z0-9._-]+$/u;
const REFERRER_DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const IP_LITERAL_REGEX = /^\d+(?:\.\d+)+$/u;
const ANON_DISTINCT_ID_REGEX = /^[\w.:-]{1,128}$/u;
const IGNORED_REFERRER_ROOTS = [
  "scout-for-lol.com",
  "discord.com",
  "discordapp.com",
] as const;

const StoredEntryAttributionSchema = z.object({
  entryReferrerDomain: z
    .string()
    .min(1)
    .max(MAX_REFERRER_DOMAIN_LENGTH)
    .optional(),
  utmSource: z.string().min(1).max(MAX_ATTRIBUTION_TOKEN_LENGTH).optional(),
  utmMedium: z.string().min(1).max(MAX_ATTRIBUTION_TOKEN_LENGTH).optional(),
  utmCampaign: z.string().min(1).max(MAX_ATTRIBUTION_TOKEN_LENGTH).optional(),
  observedAt: z.number().int().nonnegative(),
  owner: z.string().min(1).nullable(),
});

export type StoredEntryAttribution = z.infer<
  typeof StoredEntryAttributionSchema
>;

export type EntryAttributionTouch = {
  observedAt: number;
  entryReferrerDomain?: string | undefined;
  utmSource?: string | undefined;
  utmMedium?: string | undefined;
  utmCampaign?: string | undefined;
};

type EntryFields = {
  entryReferrerDomain?: string | undefined;
  utmSource?: string | undefined;
  utmMedium?: string | undefined;
  utmCampaign?: string | undefined;
};

function safeStorage(
  kind: "sessionStorage" | "localStorage",
): Storage | undefined {
  try {
    return kind === "sessionStorage"
      ? globalThis.sessionStorage
      : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function isPrivacyBlocked(): boolean {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return isTrackingBlocked({
    doNotTrack: nav?.doNotTrack,
    windowDoNotTrack: Reflect.get(globalThis, "doNotTrack"),
    globalPrivacyControl:
      nav === undefined ? undefined : Reflect.get(nav, "globalPrivacyControl"),
  });
}

function removeFromBothStorages(key: string): void {
  for (const kind of ["sessionStorage", "localStorage"] as const) {
    const store = safeStorage(kind);
    if (store === undefined) continue;
    try {
      store.removeItem(key);
    } catch {
      /* Storage unavailable. */
    }
  }
}

function writeToBothStorages(key: string, value: string): void {
  for (const kind of ["sessionStorage", "localStorage"] as const) {
    const store = safeStorage(kind);
    if (store === undefined) continue;
    try {
      store.setItem(key, value);
    } catch {
      /* Storage unavailable. */
    }
  }
}

function matchesRootDomain(candidate: string, root: string): boolean {
  return candidate === root || candidate.endsWith(`.${root}`);
}

function isIgnoredReferrerDomain(
  candidate: string,
  currentHostname?: string,
): boolean {
  if (candidate === "localhost") return true;
  if (
    IGNORED_REFERRER_ROOTS.some((root) => matchesRootDomain(candidate, root))
  ) {
    return true;
  }
  const normalizedCurrent = currentHostname
    ?.trim()
    .toLowerCase()
    .replace(/^www\./u, "");
  return (
    normalizedCurrent !== undefined &&
    normalizedCurrent.length > 0 &&
    matchesRootDomain(candidate, normalizedCurrent)
  );
}

/**
 * Sanitize a UTM parameter into a bounded lowercase token with no PII, URLs,
 * whitespace, or high-cardinality query punctuation.
 */
export function sanitizeAttributionToken(
  raw: string | null | undefined,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw
    .trim()
    .toLowerCase()
    .slice(0, MAX_ATTRIBUTION_TOKEN_LENGTH);
  if (normalized.length === 0 || !ATTRIBUTION_TOKEN_REGEX.test(normalized)) {
    return undefined;
  }
  return normalized;
}

/**
 * Extract and sanitize an external referring domain, dropping paths, queries,
 * `www.`, same-site Scout hosts, localhost, IP literals, and Discord OAuth
 * intermediary domains (`discord.com`, `discordapp.com`).
 */
export function sanitizeReferrerDomain(
  referrer: string | null | undefined,
  currentHostname?: string,
): string | undefined {
  if (typeof referrer !== "string") return undefined;
  const trimmed = referrer.trim();
  if (trimmed.length === 0) return undefined;
  const urlMatch = /^https?:\/\/([^/?#:]+)/iu.exec(trimmed);
  const candidate = (urlMatch?.[1] ?? trimmed)
    .toLowerCase()
    .replace(/^www\./u, "");
  const isValidHost =
    candidate.length > 0 &&
    candidate.length <= MAX_REFERRER_DOMAIN_LENGTH &&
    !IP_LITERAL_REGEX.test(candidate) &&
    REFERRER_DOMAIN_REGEX.test(candidate);
  if (!isValidHost || isIgnoredReferrerDomain(candidate, currentHostname)) {
    return undefined;
  }
  return candidate;
}

function hasAnyAttributionField(fields: EntryFields): boolean {
  return (
    fields.entryReferrerDomain !== undefined ||
    fields.utmSource !== undefined ||
    fields.utmMedium !== undefined ||
    fields.utmCampaign !== undefined
  );
}

function compactEntryFields(fields: EntryFields): EntryFields {
  return {
    ...(fields.entryReferrerDomain === undefined
      ? {}
      : { entryReferrerDomain: fields.entryReferrerDomain }),
    ...(fields.utmSource === undefined ? {} : { utmSource: fields.utmSource }),
    ...(fields.utmMedium === undefined ? {} : { utmMedium: fields.utmMedium }),
    ...(fields.utmCampaign === undefined
      ? {}
      : { utmCampaign: fields.utmCampaign }),
  };
}

function parseAndSanitizeRecord(
  raw: string | null,
  now: number,
  currentHostname?: string,
): StoredEntryAttribution | undefined {
  if (raw === null) return undefined;
  try {
    const parsed = StoredEntryAttributionSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    if (
      parsed.data.observedAt > now ||
      now - parsed.data.observedAt > ENTRY_ATTRIBUTION_TTL_MS
    ) {
      return undefined;
    }
    const fields = compactEntryFields({
      entryReferrerDomain: sanitizeReferrerDomain(
        parsed.data.entryReferrerDomain,
        currentHostname,
      ),
      utmSource: sanitizeAttributionToken(parsed.data.utmSource),
      utmMedium: sanitizeAttributionToken(parsed.data.utmMedium),
      utmCampaign: sanitizeAttributionToken(parsed.data.utmCampaign),
    });
    if (!hasAnyAttributionField(fields)) return undefined;
    return {
      ...fields,
      observedAt: parsed.data.observedAt,
      owner: parsed.data.owner,
    };
  } catch {
    return undefined;
  }
}

function readStoredRecord(
  now: number,
  currentHostname?: string,
): StoredEntryAttribution | undefined {
  for (const kind of ["sessionStorage", "localStorage"] as const) {
    const store = safeStorage(kind);
    if (store === undefined) continue;
    try {
      const raw = store.getItem(ENTRY_ATTRIBUTION_STORAGE_KEY);
      if (raw === null) continue;
      const parsed = parseAndSanitizeRecord(raw, now, currentHostname);
      if (parsed !== undefined) {
        return parsed;
      }
      store.removeItem(ENTRY_ATTRIBUTION_STORAGE_KEY);
    } catch {
      /* Storage unavailable. */
    }
  }
  return undefined;
}

function extractEntryFieldsFromContext(
  search: string,
  referrer: string,
  currentHostname?: string,
): EntryFields {
  const params = new URLSearchParams(search);
  return compactEntryFields({
    entryReferrerDomain: sanitizeReferrerDomain(referrer, currentHostname),
    utmSource: sanitizeAttributionToken(params.get("utm_source")),
    utmMedium: sanitizeAttributionToken(params.get("utm_medium")),
    utmCampaign: sanitizeAttributionToken(params.get("utm_campaign")),
  });
}

function browserHostname(): string | undefined {
  return typeof globalThis.location === "object"
    ? globalThis.location.hostname
    : undefined;
}

/**
 * Persist first-touch entry attribution across both `sessionStorage` and
 * `localStorage` so it survives a cross-origin Discord OAuth redirect.
 * Existing valid first-touch attribution is preserved rather than overwritten.
 */
export function captureEntryAttribution(input?: {
  search?: string | undefined;
  referrer?: string | undefined;
  currentHostname?: string | undefined;
  owner?: string | null | undefined;
  now?: number | undefined;
}): StoredEntryAttribution | undefined {
  if (isPrivacyBlocked()) {
    clearEntryAttribution();
    return undefined;
  }
  const now = input?.now ?? Date.now();
  const currentHostname = input?.currentHostname ?? browserHostname();
  const existing = readStoredRecord(now, currentHostname);
  if (existing !== undefined) {
    const owner = input?.owner;
    const nextRecord =
      owner !== undefined && owner !== null && existing.owner === null
        ? { ...existing, owner }
        : existing;
    writeToBothStorages(
      ENTRY_ATTRIBUTION_STORAGE_KEY,
      JSON.stringify(nextRecord),
    );
    return nextRecord;
  }

  const search =
    input?.search ??
    (typeof globalThis.location === "object" ? globalThis.location.search : "");
  const referrer =
    input?.referrer ?? (typeof document === "object" ? document.referrer : "");
  const fields = extractEntryFieldsFromContext(
    search,
    referrer,
    currentHostname,
  );
  if (!hasAnyAttributionField(fields)) {
    return undefined;
  }

  const record: StoredEntryAttribution = {
    ...fields,
    observedAt: now,
    owner: input?.owner ?? null,
  };
  writeToBothStorages(ENTRY_ATTRIBUTION_STORAGE_KEY, JSON.stringify(record));
  return record;
}

/** Read current valid entry attribution without consuming it. */
export function readEntryAttribution(
  owner?: string | null,
  now = Date.now(),
): StoredEntryAttribution | undefined {
  if (isPrivacyBlocked()) {
    clearEntryAttribution();
    return undefined;
  }
  const record = readStoredRecord(now, browserHostname());
  if (record === undefined) return undefined;
  if (owner !== undefined && record.owner !== null && record.owner !== owner) {
    return undefined;
  }
  return record;
}

/**
 * Bind an anonymous first-touch attribution record to the first signed-in
 * account, and drop it on sign-out, account switch, expiration, or DNT/GPC.
 */
export function syncEntryAttribution(
  owner: string | undefined,
  now = Date.now(),
): void {
  if (isPrivacyBlocked()) {
    clearEntryAttribution();
    return;
  }
  const record = readStoredRecord(now, browserHostname());
  if (record === undefined) return;
  if (record.owner !== null && record.owner !== owner) {
    clearEntryAttribution();
    return;
  }
  if (owner !== undefined && record.owner === null) {
    writeToBothStorages(
      ENTRY_ATTRIBUTION_STORAGE_KEY,
      JSON.stringify({ ...record, owner }),
    );
  }
}

/** Consume first-touch entry attribution once after a confirmed session. */
export function takeEntryAttribution(
  owner: string,
  now = Date.now(),
): EntryAttributionTouch | undefined {
  syncEntryAttribution(owner, now);
  if (isPrivacyBlocked()) {
    clearEntryAttribution();
    return undefined;
  }
  const record = readStoredRecord(now, browserHostname());
  clearEntryAttribution();
  if (record === undefined || record.owner !== owner) return undefined;
  return {
    observedAt: record.observedAt,
    ...compactEntryFields(record),
  };
}

/** Drop stored entry attribution from both browser storages. */
export function clearEntryAttribution(): void {
  removeFromBothStorages(ENTRY_ATTRIBUTION_STORAGE_KEY);
}

/** Map stored entry attribution into bounded snake_case analytics properties. */
export function entryAttributionAnalyticsProperties(
  record: StoredEntryAttribution | undefined,
): Record<string, string> {
  if (record === undefined) return {};
  return {
    ...(record.entryReferrerDomain === undefined
      ? {}
      : { entry_referrer_domain: record.entryReferrerDomain }),
    ...(record.utmSource === undefined
      ? {}
      : { entry_utm_source: record.utmSource }),
    ...(record.utmMedium === undefined
      ? {}
      : { entry_utm_medium: record.utmMedium }),
    ...(record.utmCampaign === undefined
      ? {}
      : { entry_utm_campaign: record.utmCampaign }),
  };
}

/** Attach preserved first-touch entry attribution to an outgoing event payload. */
export function attachEntryAttributionProperties(
  properties: Record<string, unknown>,
): void {
  const entryProps = entryAttributionAnalyticsProperties(
    readEntryAttribution(),
  );
  for (const [key, value] of Object.entries(entryProps)) {
    if (properties[key] === undefined) {
      properties[key] = value;
    }
  }
}

/**
 * Snapshot the anonymous distinct_id right before redirecting to Discord OAuth
 * so `$identify` can still link pre-login events if cookie/localStorage state
 * was cleared or isolated across the redirect.
 */
export function savePreLoginAnonDistinctId(distinctId: string): void {
  if (isPrivacyBlocked()) {
    clearPreLoginAnonDistinctId();
    return;
  }
  const trimmed = distinctId.trim();
  if (!ANON_DISTINCT_ID_REGEX.test(trimmed)) return;
  const store = safeStorage("sessionStorage");
  if (store === undefined) return;
  try {
    store.setItem(PRE_LOGIN_ANON_ID_STORAGE_KEY, trimmed);
  } catch {
    /* Storage unavailable. */
  }
}

export function readPreLoginAnonDistinctId(): string | undefined {
  if (isPrivacyBlocked()) {
    clearPreLoginAnonDistinctId();
    return undefined;
  }
  const store = safeStorage("sessionStorage");
  if (store === undefined) return undefined;
  try {
    const raw = store.getItem(PRE_LOGIN_ANON_ID_STORAGE_KEY);
    if (raw === null) return undefined;
    const trimmed = raw.trim();
    if (!ANON_DISTINCT_ID_REGEX.test(trimmed)) {
      store.removeItem(PRE_LOGIN_ANON_ID_STORAGE_KEY);
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

export function clearPreLoginAnonDistinctId(): void {
  const store = safeStorage("sessionStorage");
  if (store === undefined) return;
  try {
    store.removeItem(PRE_LOGIN_ANON_ID_STORAGE_KEY);
  } catch {
    /* Storage unavailable. */
  }
}

function hasPersistedAnalyticsDistinctId(): boolean {
  try {
    if (
      typeof document === "object" &&
      /(?:^|;\s*)_sj_aid=[^;]+/u.test(document.cookie)
    ) {
      return true;
    }
  } catch {
    /* Cookie unavailable. */
  }
  const local = safeStorage("localStorage");
  try {
    const localId = local?.getItem("_sj_aid") ?? null;
    return localId !== null && localId.length > 0;
  } catch {
    return false;
  }
}

/**
 * Returns a browser-client bootstrap identity when `_sj_aid` was dropped across
 * a Discord OAuth redirect but our pre-login anonymous snapshot survived.
 */
export function readPreLoginIdentityBootstrap():
  | { distinctId: string; isIdentified: false }
  | undefined {
  if (hasPersistedAnalyticsDistinctId()) return undefined;
  const preLoginAnonId = readPreLoginAnonDistinctId();
  return preLoginAnonId === undefined
    ? undefined
    : { distinctId: preLoginAnonId, isIdentified: false };
}
