import { afterEach, describe, expect, it, vi } from "vitest";
import { syncInstallTouch, takeInstallTouch } from "#src/lib/install-touch.ts";

function setup(touch: unknown, signals: { dnt?: string; gpc?: boolean } = {}) {
  const values = new Map([["scout_install_touch", JSON.stringify(touch)]]);
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  vi.stubGlobal("sessionStorage", sessionStorage);
  vi.stubGlobal("navigator", {
    doNotTrack: signals.dnt,
    globalPrivacyControl: signals.gpc,
  });
  return values;
}

function setupStorage(entries: readonly (readonly [string, unknown])[]) {
  const values = new Map(
    entries.map(([key, value]) => [key, JSON.stringify(value)] as const),
  );
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  vi.stubGlobal("sessionStorage", store);
  vi.stubGlobal("localStorage", store);
  vi.stubGlobal("navigator", {});
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("install campaign touch", () => {
  const now = 1_800_000_000_000;
  const touch = {
    source: "pinterest",
    observedAt: now,
    owner: null,
  };

  it("binds an anonymous touch once and consumes it only once", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    setup(touch);
    syncInstallTouch(undefined);
    syncInstallTouch("account-a");
    expect(takeInstallTouch("account-a")).toEqual({
      source: "pinterest",
      observedAt: now,
    });
    expect(takeInstallTouch("account-a")).toBeUndefined();
  });

  it("clears on account switch, sign-out, expiration, or changed privacy signals", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    for (const [owner, age, signals] of [
      ["account-b", 0, {}],
      [undefined, 0, {}],
      ["account-a", 30 * 60_000 + 1, {}],
      ["account-a", 0, { dnt: "1" }],
      ["account-a", 0, { gpc: true }],
    ] as const) {
      const values = setup(
        { ...touch, owner: "account-a", observedAt: now - age },
        signals,
      );
      syncInstallTouch(owner);
      expect(values.size).toBe(0);
    }
  });

  it("drops malformed or future touches", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    for (const value of [
      { ...touch, observedAt: now + 1 },
      { ...touch, source: "other" },
    ]) {
      const values = setup(value);
      syncInstallTouch("account-a");
      expect(values.size).toBe(0);
    }
  });

  it("forwards first-touch entry attribution across OAuth when no Pinterest touch exists", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    setupStorage([
      [
        "scout_entry_attribution",
        {
          entryReferrerDomain: "chatgpt.com",
          utmSource: "chatgpt",
          utmMedium: "referral",
          observedAt: now,
          owner: null,
        },
      ],
    ]);

    syncInstallTouch("account-a");
    expect(takeInstallTouch("account-a")).toEqual({
      observedAt: now,
      entryReferrerDomain: "chatgpt.com",
      utmSource: "chatgpt",
      utmMedium: "referral",
    });
    expect(takeInstallTouch("account-a")).toBeUndefined();
  });

  it("does not blend a non-Pinterest first-touch campaign with a newer Pinterest touch", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    setupStorage([
      [
        "scout_entry_attribution",
        {
          entryReferrerDomain: "google.com",
          utmSource: "google",
          utmMedium: "cpc",
          utmCampaign: "spring_launch",
          observedAt: now - 60_000,
          owner: null,
        },
      ],
      ["scout_install_touch", touch],
    ]);

    syncInstallTouch("account-a");
    expect(takeInstallTouch("account-a")).toEqual({
      source: "pinterest",
      observedAt: now,
    });
  });
});
