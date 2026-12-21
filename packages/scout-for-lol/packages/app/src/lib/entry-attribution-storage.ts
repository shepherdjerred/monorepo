import { isTrackingBlocked } from "@shepherdjerred/analytics-client/shared";

export const PRE_LOGIN_ANON_ID_STORAGE_KEY = "scout_pre_login_aid";

const ANON_DISTINCT_ID_REGEX = /^[\w.:-]{1,128}$/u;

export function safeStorage(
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

export function isPrivacyBlocked(): boolean {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return isTrackingBlocked({
    doNotTrack: nav?.doNotTrack,
    windowDoNotTrack: Reflect.get(globalThis, "doNotTrack"),
    globalPrivacyControl:
      nav === undefined ? undefined : Reflect.get(nav, "globalPrivacyControl"),
  });
}

export function removeFromBothStorages(key: string): void {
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

export function writeToBothStorages(key: string, value: string): void {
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
