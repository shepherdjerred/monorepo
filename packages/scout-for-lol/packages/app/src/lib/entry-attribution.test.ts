import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureEntryAttribution,
  ENTRY_ATTRIBUTION_STORAGE_KEY,
  ENTRY_ATTRIBUTION_TTL_MS,
  entryAttributionAnalyticsProperties,
  readEntryAttribution,
  sanitizeAttributionToken,
  sanitizeReferrerDomain,
  syncEntryAttribution,
  takeEntryAttribution,
} from "#src/lib/entry-attribution.ts";
import {
  clearPreLoginAnonDistinctId,
  PRE_LOGIN_ANON_ID_STORAGE_KEY,
  readPreLoginAnonDistinctId,
  savePreLoginAnonDistinctId,
} from "#src/lib/entry-attribution-storage.ts";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
      key: (index: number) => [...map.keys()][index] ?? null,
      get length() {
        return map.size;
      },
    } satisfies Storage,
  };
}

function setupBrowserEnv(options?: {
  sessionInitial?: Record<string, string>;
  localInitial?: Record<string, string>;
  dnt?: string;
  gpc?: boolean;
  hostname?: string;
  search?: string;
  referrer?: string;
}) {
  const session = createMemoryStorage(options?.sessionInitial);
  const local = createMemoryStorage(options?.localInitial);
  vi.stubGlobal("sessionStorage", session.storage);
  vi.stubGlobal("localStorage", local.storage);
  vi.stubGlobal("navigator", {
    doNotTrack: options?.dnt,
    globalPrivacyControl: options?.gpc,
  });
  vi.stubGlobal("location", {
    hostname: options?.hostname ?? "scout-for-lol.com",
    search: options?.search ?? "",
  });
  vi.stubGlobal("document", {
    referrer: options?.referrer ?? "",
  });
  return { session: session.map, local: local.map };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("entry attribution sanitization", () => {
  it("sanitizes valid UTM tokens and rejects PII or punctuation", () => {
    expect(sanitizeAttributionToken("  ChatGPT_Search  ")).toBe(
      "chatgpt_search",
    );
    expect(sanitizeAttributionToken("a".repeat(80))).toHaveLength(64);
    expect(sanitizeAttributionToken("user@example.com")).toBeUndefined();
    expect(sanitizeAttributionToken("foo bar")).toBeUndefined();
    expect(
      sanitizeAttributionToken("https://evil.example/path"),
    ).toBeUndefined();
    expect(sanitizeAttributionToken("")).toBeUndefined();
  });

  it("extracts clean external referrer domains and excludes Discord and same-site hosts", () => {
    expect(
      sanitizeReferrerDomain("https://www.google.com/search?q=lol+bot"),
    ).toBe("google.com");
    expect(
      sanitizeReferrerDomain("https://chatgpt.com/c/secret-conversation-id"),
    ).toBe("chatgpt.com");
    expect(
      sanitizeReferrerDomain("https://discord.com/oauth2/authorize"),
    ).toBeUndefined();
    expect(
      sanitizeReferrerDomain("https://ptb.discord.com/channels/123"),
    ).toBeUndefined();
    expect(
      sanitizeReferrerDomain("https://discordapp.com/oauth2/authorize"),
    ).toBeUndefined();
    expect(
      sanitizeReferrerDomain("https://scout-for-lol.com/getting-started/"),
    ).toBeUndefined();
    expect(
      sanitizeReferrerDomain("https://beta.scout-for-lol.com/app/login"),
    ).toBeUndefined();
    expect(sanitizeReferrerDomain("https://127.0.0.1:4321/")).toBeUndefined();
    expect(
      sanitizeReferrerDomain("https://custom.example/page", "custom.example"),
    ).toBeUndefined();
  });
});

describe("entry attribution OAuth round-trip preservation", () => {
  const now = 1_800_000_000_000;

  it("persists first-touch ChatGPT attribution before OAuth and survives discord.com return", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { session, local } = setupBrowserEnv({
      referrer: "https://chatgpt.com/c/12345",
      search: "?utm_source=ChatGPT&utm_medium=referral&utm_campaign=organic",
    });

    const captured = captureEntryAttribution();
    expect(captured).toEqual({
      entryReferrerDomain: "chatgpt.com",
      utmSource: "chatgpt",
      utmMedium: "referral",
      utmCampaign: "organic",
      observedAt: now,
      owner: null,
    });
    expect(session.has(ENTRY_ATTRIBUTION_STORAGE_KEY)).toBe(true);
    expect(local.has(ENTRY_ATTRIBUTION_STORAGE_KEY)).toBe(true);

    // Simulate returning from Discord OAuth where document.referrer is discord.com
    // and sessionStorage was isolated/cleared, leaving only localStorage.
    session.clear();
    vi.stubGlobal("document", {
      referrer: "https://discord.com/oauth2/authorize",
    });
    vi.stubGlobal("location", {
      hostname: "scout-for-lol.com",
      search: "",
    });

    const afterOAuth = captureEntryAttribution({ now: now + 60_000 });
    expect(afterOAuth?.entryReferrerDomain).toBe("chatgpt.com");
    expect(afterOAuth?.utmSource).toBe("chatgpt");
    expect(entryAttributionAnalyticsProperties(afterOAuth)).toEqual({
      entry_referrer_domain: "chatgpt.com",
      entry_utm_source: "chatgpt",
      entry_utm_medium: "referral",
      entry_utm_campaign: "organic",
    });

    // Bind to signed-in user and consume once on install completion.
    syncEntryAttribution("account-a", now + 65_000);
    expect(takeEntryAttribution("account-a", now + 70_000)).toEqual({
      observedAt: now,
      entryReferrerDomain: "chatgpt.com",
      utmSource: "chatgpt",
      utmMedium: "referral",
      utmCampaign: "organic",
    });
    expect(takeEntryAttribution("account-a", now + 75_000)).toBeUndefined();
    expect(session.size).toBe(0);
    expect(local.size).toBe(0);
  });

  it("drops entry attribution on sign-out, account switch, expiry, or DNT/GPC", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const seed = JSON.stringify({
      entryReferrerDomain: "google.com",
      observedAt: now,
      owner: "account-a",
    });

    for (const [owner, deltaMs, privacy] of [
      ["account-b", 0, {}],
      [undefined, 0, {}],
      ["account-a", ENTRY_ATTRIBUTION_TTL_MS + 1, {}],
      ["account-a", 0, { dnt: "1" }],
      ["account-a", 0, { gpc: true }],
    ] as const) {
      const { session, local } = setupBrowserEnv({
        sessionInitial: { [ENTRY_ATTRIBUTION_STORAGE_KEY]: seed },
        localInitial: { [ENTRY_ATTRIBUTION_STORAGE_KEY]: seed },
        ...privacy,
      });
      syncEntryAttribution(owner, now + deltaMs);
      expect(session.has(ENTRY_ATTRIBUTION_STORAGE_KEY)).toBe(false);
      expect(local.has(ENTRY_ATTRIBUTION_STORAGE_KEY)).toBe(false);
      expect(readEntryAttribution("account-a", now + deltaMs)).toBeUndefined();
    }
  });

  it("snapshots and clears pre-login anonymous distinct_id while respecting privacy", () => {
    const { session } = setupBrowserEnv();
    savePreLoginAnonDistinctId("anon-pre-oauth-123");
    expect(session.get(PRE_LOGIN_ANON_ID_STORAGE_KEY)).toBe(
      "anon-pre-oauth-123",
    );
    expect(readPreLoginAnonDistinctId()).toBe("anon-pre-oauth-123");

    clearPreLoginAnonDistinctId();
    expect(readPreLoginAnonDistinctId()).toBeUndefined();

    // Respects GPC
    setupBrowserEnv({
      gpc: true,
      sessionInitial: {
        [PRE_LOGIN_ANON_ID_STORAGE_KEY]: "anon-pre-oauth-123",
      },
    });
    expect(readPreLoginAnonDistinctId()).toBeUndefined();
  });
});
