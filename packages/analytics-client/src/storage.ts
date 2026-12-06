import { type AnalyticsProperties, generateUuid } from "./shared.ts";

export const ANON_ID_KEY = "_sj_aid";
export const IDENTIFIED_KEY = "_sj_identified";
export const SESSION_ID_KEY = "_sj_sid";
export const SESSION_PROPS_KEY = "_sj_sprops";
export const DEFAULT_SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const COOKIE_MAX_AGE_SECONDS = 31_536_000;

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export type PersistenceEnv = {
  readonly readCookie: () => string;
  readonly writeCookie: (cookieString: string) => void;
  readonly localStorage: StorageLike | undefined;
  readonly sessionStorage: StorageLike | undefined;
  readonly now: () => number;
};

function readCookieValue(cookieHeader: string, name: string): string | null {
  if (cookieHeader.length === 0) {
    return null;
  }
  const prefix = `${name}=`;
  for (const rawPart of cookieHeader.split(";")) {
    const part = rawPart.trim();
    if (part.startsWith(prefix)) {
      const encoded = part.slice(prefix.length);
      if (encoded.length === 0) {
        return null;
      }
      try {
        return decodeURIComponent(encoded);
      } catch {
        return encoded;
      }
    }
  }
  return null;
}

function safeGetItem(
  storage: StorageLike | undefined,
  key: string,
): string | null {
  if (storage === undefined) {
    return null;
  }
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(
  storage: StorageLike | undefined,
  key: string,
  value: string,
): void {
  if (storage === undefined) {
    return;
  }
  try {
    storage.setItem(key, value);
  } catch {
    // Private browsing or quota errors degrade to in-memory state.
  }
}

function safeRemoveItem(storage: StorageLike | undefined, key: string): void {
  if (storage === undefined) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal failures in restricted contexts.
  }
}

export type IdentityStore = {
  getDistinctId: () => string;
  isIdentified: () => boolean;
  setIdentity: (distinctId: string, identified: boolean) => void;
  resetIdentity: () => string;
  getSessionId: () => string;
  resetSession: () => string;
  readSessionProperties: () => AnalyticsProperties;
  writeSessionProperties: (props: AnalyticsProperties) => void;
};

type SessionRecord = {
  id: string;
  expiresAt: number;
};

function parseSessionRecord(raw: string | null): SessionRecord | null {
  if (raw === null || raw.length === 0) {
    return null;
  }
  const sep = raw.indexOf("|");
  if (sep <= 0) {
    return null;
  }
  const id = raw.slice(0, sep);
  const expiresAt = Number(raw.slice(sep + 1));
  return id.length === 0 || !Number.isFinite(expiresAt)
    ? null
    : { id, expiresAt };
}

function parseSessionProperties(raw: string | null): AnalyticsProperties {
  if (raw === null || raw.length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return Object.fromEntries(Object.entries(parsed));
    }
  } catch {
    // Corrupt sessionStorage data resets cleanly.
  }
  return {};
}

export function createIdentityStore(
  env: PersistenceEnv,
  options: {
    readonly sessionTimeoutMs?: number | undefined;
    readonly bootstrap?:
      | {
          readonly distinctId?: string | undefined;
          readonly isIdentified?: boolean | undefined;
        }
      | undefined;
  } = {},
): IdentityStore {
  const sessionTimeoutMs =
    options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;

  function persistDistinctId(id: string): void {
    const encoded = encodeURIComponent(id);
    try {
      env.writeCookie(
        `${ANON_ID_KEY}=${encoded}; SameSite=Lax; Secure; Max-Age=${String(COOKIE_MAX_AGE_SECONDS)}; Path=/`,
      );
    } catch {
      // Fall back to localStorage below.
    }
    safeSetItem(env.localStorage, ANON_ID_KEY, id);
  }

  function persistIdentifiedFlag(identified: boolean): void {
    if (identified) {
      safeSetItem(env.localStorage, IDENTIFIED_KEY, "1");
    } else {
      safeRemoveItem(env.localStorage, IDENTIFIED_KEY);
    }
  }

  function loadInitialIdentity(): { distinctId: string; identified: boolean } {
    let cookieId: string | null;
    try {
      cookieId = readCookieValue(env.readCookie(), ANON_ID_KEY);
    } catch {
      cookieId = null;
    }
    const storedId = cookieId ?? safeGetItem(env.localStorage, ANON_ID_KEY);
    if (storedId !== null && storedId.length > 0) {
      const identified = safeGetItem(env.localStorage, IDENTIFIED_KEY) === "1";
      return { distinctId: storedId, identified };
    }

    const bootstrapId = options.bootstrap?.distinctId;
    if (bootstrapId !== undefined && bootstrapId.length > 0) {
      const identified = options.bootstrap?.isIdentified === true;
      persistDistinctId(bootstrapId);
      persistIdentifiedFlag(identified);
      return { distinctId: bootstrapId, identified };
    }

    const freshId = generateUuid();
    persistDistinctId(freshId);
    persistIdentifiedFlag(false);
    return { distinctId: freshId, identified: false };
  }

  const initial = loadInitialIdentity();
  let currentDistinctId = initial.distinctId;
  let currentIdentified = initial.identified;
  let memorySession: SessionRecord | null = null;
  let memorySessionProps: AnalyticsProperties = parseSessionProperties(
    safeGetItem(env.sessionStorage, SESSION_PROPS_KEY),
  );

  function saveSession(record: SessionRecord): void {
    memorySession = record;
    safeSetItem(
      env.sessionStorage,
      SESSION_ID_KEY,
      `${record.id}|${String(record.expiresAt)}`,
    );
  }

  function getSessionId(): string {
    const now = env.now();
    const stored =
      parseSessionRecord(safeGetItem(env.sessionStorage, SESSION_ID_KEY)) ??
      memorySession;
    if (stored !== null && now < stored.expiresAt) {
      const renewed: SessionRecord = {
        id: stored.id,
        expiresAt: now + sessionTimeoutMs,
      };
      saveSession(renewed);
      return renewed.id;
    }
    const fresh: SessionRecord = {
      id: generateUuid(),
      expiresAt: now + sessionTimeoutMs,
    };
    saveSession(fresh);
    return fresh.id;
  }

  function resetSession(): string {
    const fresh: SessionRecord = {
      id: generateUuid(),
      expiresAt: env.now() + sessionTimeoutMs,
    };
    saveSession(fresh);
    memorySessionProps = {};
    safeRemoveItem(env.sessionStorage, SESSION_PROPS_KEY);
    return fresh.id;
  }

  return {
    getDistinctId: () => currentDistinctId,
    isIdentified: () => currentIdentified,
    setIdentity: (distinctId: string, identified: boolean) => {
      currentDistinctId = distinctId;
      currentIdentified = identified;
      persistDistinctId(distinctId);
      persistIdentifiedFlag(identified);
    },
    resetIdentity: () => {
      const freshId = generateUuid();
      currentDistinctId = freshId;
      currentIdentified = false;
      persistDistinctId(freshId);
      persistIdentifiedFlag(false);
      resetSession();
      return freshId;
    },
    getSessionId,
    resetSession,
    readSessionProperties: () => ({ ...memorySessionProps }),
    writeSessionProperties: (props: AnalyticsProperties) => {
      memorySessionProps = { ...props };
      if (Object.keys(memorySessionProps).length === 0) {
        safeRemoveItem(env.sessionStorage, SESSION_PROPS_KEY);
      } else {
        safeSetItem(
          env.sessionStorage,
          SESSION_PROPS_KEY,
          JSON.stringify(memorySessionProps),
        );
      }
    },
  };
}
