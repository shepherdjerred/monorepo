import { afterEach, describe, expect, it, vi } from "vitest";
import { createAnalyticsBrowserClient } from "./browser.ts";
import { scrollDepthBucket } from "./browser-lifecycle.ts";
import type { FrictionElementLike } from "./friction.ts";
import { ANON_ID_KEY, SESSION_ID_KEY } from "./storage.ts";
import {
  createFakeBrowserEnv,
  createMemoryStorage,
} from "./test-browser-env.ts";

function makePerfEntry(fields: Record<string, unknown>): PerformanceEntry {
  const entry = {
    name: "",
    entryType: "",
    startTime: 0,
    duration: 0,
    toJSON: () => ({}),
    ...fields,
  };
  return entry;
}

describe("scrollDepthBucket", () => {
  it("buckets scroll depth percentages into 25, 50, 75, 100", () => {
    expect(scrollDepthBucket(0)).toBe(25);
    expect(scrollDepthBucket(25)).toBe(25);
    expect(scrollDepthBucket(49)).toBe(25);
    expect(scrollDepthBucket(50)).toBe(50);
    expect(scrollDepthBucket(74)).toBe(50);
    expect(scrollDepthBucket(75)).toBe(75);
    expect(scrollDepthBucket(94)).toBe(75);
    expect(scrollDepthBucket(95)).toBe(100);
    expect(scrollDepthBucket(100)).toBe(100);
  });
});

describe("createAnalyticsBrowserClient privacy and host gating", () => {
  it("blocks all tracking when DNT or GPC is set", async () => {
    const dntBrowser = createFakeBrowserEnv({ doNotTrack: "1" });
    const dntClient = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      env: dntBrowser.env,
    });
    dntClient.capture("button_clicked");
    await dntClient.flush();
    expect(dntBrowser.fetchCalls).toHaveLength(0);
    expect(dntBrowser.cookieWrites).toHaveLength(0);

    const gpcBrowser = createFakeBrowserEnv({ globalPrivacyControl: true });
    const gpcClient = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      env: gpcBrowser.env,
    });
    gpcClient.capture("button_clicked");
    await gpcClient.flush();
    expect(gpcBrowser.fetchCalls).toHaveLength(0);
    expect(gpcBrowser.cookieWrites).toHaveLength(0);
  });

  it("blocks tracking on localhost, tailnet, or disallowed hosts", async () => {
    const localBrowser = createFakeBrowserEnv({
      href: "http://localhost:3000/app",
    });
    const localClient = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      env: localBrowser.env,
    });
    localClient.capture("test_event");
    await localClient.flush();
    expect(localBrowser.fetchCalls).toHaveLength(0);

    const wrongHostBrowser = createFakeBrowserEnv({
      href: "https://preview.scout-for-lol.com/app",
    });
    const wrongHostClient = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      allowedHosts: ["scout-for-lol.com"],
      env: wrongHostBrowser.env,
    });
    wrongHostClient.capture("test_event");
    await wrongHostClient.flush();
    expect(wrongHostBrowser.fetchCalls).toHaveLength(0);
  });
});

describe("createAnalyticsBrowserClient persistence and identity", () => {
  it("persists _sj_aid cookie with required flags and falls back to localStorage", () => {
    const browser = createFakeBrowserEnv();
    const client = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      env: browser.env,
    });

    const aid = client.getDistinctId();
    expect(aid.length).toBeGreaterThan(10);
    expect(browser.cookieWrites[0]).toContain(`${ANON_ID_KEY}=`);
    expect(browser.cookieWrites[0]).toContain(
      "SameSite=Lax; Secure; Max-Age=31536000; Path=/",
    );
    expect(browser.localStorage.getItem(ANON_ID_KEY)).toBe(aid);
    client.destroy();

    // When cookies do not persist (e.g., restricted context), localStorage keeps the ID.
    const sharedLocal = createMemoryStorage();
    sharedLocal.setItem(ANON_ID_KEY, "persisted-local-id");
    const fallbackBrowser = createFakeBrowserEnv({
      persistCookies: false,
      localStorage: sharedLocal,
    });
    const fallbackClient = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      env: fallbackBrowser.env,
    });
    expect(fallbackClient.getDistinctId()).toBe("persisted-local-id");
    fallbackClient.destroy();
  });

  it("maintains _sj_sid with a 30-minute sliding expiry", () => {
    const browser = createFakeBrowserEnv({ startTimeMs: 1_000_000 });
    const client = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      env: browser.env,
    });

    const firstSession = client.getSessionId();
    expect(browser.sessionStorage.getItem(SESSION_ID_KEY)).toContain(
      firstSession,
    );

    // 20 minutes later: slides expiry forward, keeps same session ID.
    browser.advanceClock(20 * 60 * 1000);
    expect(client.getSessionId()).toBe(firstSession);

    // Another 20 minutes later (40 min from start, 20 min from last slide): still valid.
    browser.advanceClock(20 * 60 * 1000);
    expect(client.getSessionId()).toBe(firstSession);

    // 31 minutes of inactivity: rotates to a new session ID.
    browser.advanceClock(31 * 60 * 1000);
    const nextSession = client.getSessionId();
    expect(nextSession).not.toBe(firstSession);
    client.destroy();
  });

  it("handles identify transitions, user switching, and reset cleanly with optOutByDefault", async () => {
    const browser = createFakeBrowserEnv();
    const client = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      optOutByDefault: true,
      env: browser.env,
    });

    // While opted out, captures are dropped.
    client.capture("dropped_before_opt_in");
    await client.flush();
    expect(browser.fetchCalls).toHaveLength(0);

    client.optInCapturing();
    const anonId = client.getDistinctId();
    expect(client.isIdentified()).toBe(false);

    // Anonymous -> identified sends $identify with anon_distinct_id.
    client.identify("user-alice");
    expect(client.isIdentified()).toBe(true);
    expect(client.getDistinctId()).toBe("user-alice");

    // Repeated identify for the same user emits nothing.
    client.identify("user-alice");

    // Switching to another identified user rotates session and omits anon_distinct_id.
    const aliceSession = client.getSessionId();
    client.identify("user-bob");
    expect(client.getDistinctId()).toBe("user-bob");
    expect(client.getSessionId()).not.toBe(aliceSession);

    await client.flush();
    const events = browser.fetchCalls.flatMap((call) => call.body.batch);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event: "$identify",
      distinct_id: "user-alice",
      anon_distinct_id: anonId,
    });
    expect(events[1]).toMatchObject({
      event: "$identify",
      distinct_id: "user-bob",
    });
    expect(events[1]?.anon_distinct_id).toBeUndefined();

    // Reset mints a new anonymous UUID, clears identified flag, and restores optOutByDefault.
    client.reset();
    expect(client.isIdentified()).toBe(false);
    expect(client.getDistinctId()).not.toBe("user-bob");
    expect(client.getDistinctId()).not.toBe(anonId);

    client.capture("dropped_after_reset_due_to_opt_out_default");
    await client.flush();
    expect(browser.fetchCalls).toHaveLength(1);
    client.destroy();
  });

  it("retains $identify called while opted out and emits it once optInCapturing opens the gate", async () => {
    const browser = createFakeBrowserEnv({
      href: "https://scout-for-lol.com/app",
    });
    const client = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      optOutByDefault: true,
      capturePageview: false,
      env: browser.env,
    });

    const anonId = client.getDistinctId();
    client.identify("user-charlie");
    expect(client.isIdentified()).toBe(true);
    expect(client.getDistinctId()).toBe("user-charlie");

    // Still opted out: nothing leaves the browser yet.
    await client.flush();
    expect(browser.fetchCalls).toHaveLength(0);

    // Opening the gate flushes the deferred $identify with the prior anon_distinct_id.
    client.optInCapturing();
    await client.flush();
    const events = browser.fetchCalls.flatMap((call) => call.body.batch);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: "$identify",
      distinct_id: "user-charlie",
      anon_distinct_id: anonId,
    });
    client.destroy();
  });
});

describe("createAnalyticsBrowserClient events, SPA, pageleave, web vitals, and hooks", () => {
  it("captures initial $pageview, SPA history changes, super/session properties, and beforeSend", async () => {
    const browser = createFakeBrowserEnv({
      href: "https://scout-for-lol.com/app/home?utm_source=discord&utm_campaign=spring",
      referrer: "https://reddit.com/r/leagueoflegends",
      title: "Scout Home",
    });

    const client = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: "history_change",
      beforeSend: (evt) => {
        if (evt.event === "drop_me") {
          return null;
        }
        return {
          ...evt,
          properties: {
            ...evt.properties,
            rewritten: true,
          },
        };
      },
      env: browser.env,
    });

    client.register({ site_hostname: "scout-for-lol.com" });
    client.registerForSession({ guild_id: "guild-42" });

    // SPA pushState triggers a new $pageview.
    browser.fakeWin.history.pushState({}, "", "/app/matches");
    // Same-URL replaceState does not duplicate $pageview.
    browser.fakeWin.history.replaceState({}, "", "/app/matches");
    // popstate to new path triggers $pageview.
    browser.navigatePopstate("/app/dares");

    client.capture("drop_me");
    client.unregisterForSession("guild_id");
    client.capture("dare_created", { stakes: 100 });

    await client.flush();
    expect(browser.fetchCalls[0]?.keepalive).toBe(true);
    const events = browser.fetchCalls.flatMap((c) => c.body.batch);

    expect(events.map((e) => e.event)).toEqual([
      "$pageview",
      "$pageview",
      "$pageview",
      "dare_created",
    ]);
    expect(events[0]?.properties).toMatchObject({
      $pathname: "/app/home",
      $referrer_domain: "reddit.com",
      utm_source: "discord",
      utm_campaign: "spring",
      $title: "Scout Home",
      rewritten: true,
    });
    expect(events[1]?.properties).toMatchObject({
      $pathname: "/app/matches",
      site_hostname: "scout-for-lol.com",
      guild_id: "guild-42",
    });
    expect(events[3]?.properties?.["guild_id"]).toBeUndefined();
    expect(events[3]?.properties?.["stakes"]).toBe(100);

    client.destroy();
    expect(browser.fakeWin.history.pushState).toBe(browser.basePushState);
    expect(browser.fakeWin.history.replaceState).toBe(browser.baseReplaceState);
  });

  it("emits $pageleave with visible dwell_ms and bucketed max_scroll_pct and $web_vitals via sendBeacon", async () => {
    const browser = createFakeBrowserEnv({
      href: "https://sjer.red/posts/analytics",
      scrollHeight: 2000,
      innerHeight: 500,
      scrollY: 0,
      startTimeMs: 10_000,
    });

    const client = createAnalyticsBrowserClient({
      siteKey: "sjer-red",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      env: browser.env,
    });

    // Record Core Web Vitals entries via PerformanceObserver.
    browser.emitPerfEntries("paint", [
      makePerfEntry({ name: "first-contentful-paint", startTime: 420.4 }),
    ]);
    browser.emitPerfEntries("largest-contentful-paint", [
      makePerfEntry({ startTime: 1250.7 }),
    ]);
    browser.emitPerfEntries("layout-shift", [
      makePerfEntry({ startTime: 500, value: 0.05, hadRecentInput: false }),
      makePerfEntry({ startTime: 700, value: 0.03, hadRecentInput: false }),
      makePerfEntry({ startTime: 800, value: 0.5, hadRecentInput: true }),
    ]);
    browser.emitPerfEntries("event", [
      makePerfEntry({ interactionId: 1, duration: 84 }),
      makePerfEntry({ interactionId: 2, duration: 136 }),
    ]);

    // User spends 4.5s visible and scrolls to 75% (scrollY 1000 + innerHeight 500 = 1500 / 2000).
    browser.advanceClock(4500);
    browser.setScrollY(1000);

    // Hide tab -> emits $web_vitals and $pageleave via sendBeacon.
    browser.setVisibility("hidden");
    // Subsequent pagehide does NOT double-emit $pageleave or $web_vitals.
    browser.advanceClock(10_000);
    browser.triggerPageHide();
    await browser.waitBeacons();

    const beaconEvents = browser.beaconCalls.flatMap((c) => c.body.batch);
    const vitals = beaconEvents.find((e) => e.event === "$web_vitals");
    const pageleaves = beaconEvents.filter((e) => e.event === "$pageleave");

    expect(vitals?.properties).toMatchObject({
      $web_vitals_FCP_value: 420,
      $web_vitals_LCP_value: 1251,
      $web_vitals_CLS_value: 0.08,
      $web_vitals_INP_value: 136,
    });
    expect(pageleaves).toHaveLength(1);
    expect(pageleaves[0]?.properties).toMatchObject({
      dwell_ms: 4500,
      max_scroll_pct: 75,
    });

    client.destroy();
  });

  it("supports instant sendBeacon capture and falls back to fetch keepalive when sendBeacon fails", async () => {
    const browser = createFakeBrowserEnv({ sendBeaconResult: false });
    const client = createAnalyticsBrowserClient({
      siteKey: "scout",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      env: browser.env,
    });

    client.capture(
      "outbound_clicked",
      { target: "discord" },
      { sendInstantly: true, transport: "sendBeacon" },
    );
    await client.flush();

    expect(browser.beaconCalls).toHaveLength(0);
    expect(browser.fetchCalls).toHaveLength(1);
    expect(browser.fetchCalls[0]?.keepalive).toBe(true);
    expect(browser.fetchCalls[0]?.body.batch[0]?.event).toBe(
      "outbound_clicked",
    );
    client.destroy();
  });
});

describe("createAnalyticsBrowserClient friction events", () => {
  const paragraph: FrictionElementLike = {
    tagName: "P",
    parentElement: null,
    getAttribute: () => null,
    closest: () => null,
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("records the page each click happened on, without its query string or hash", async () => {
    vi.useFakeTimers();
    const browser = createFakeBrowserEnv({
      href: "https://beta.scout-for-lol.com/pricing?q=private-search#section",
    });
    const client = createAnalyticsBrowserClient({
      siteKey: "scout-beta",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: "history_change",
      env: browser.env,
    });

    browser.click(paragraph);
    vi.advanceTimersByTime(500);
    browser.fakeWin.history.pushState({}, "", "/features?q=private-search");
    browser.click(paragraph);
    browser.click(paragraph);
    browser.click(paragraph);
    await client.flush();

    const friction = browser.fetchCalls
      .flatMap((call) => call.body.batch)
      .filter(({ event }) => event === "$dead_click" || event === "$rageclick");
    expect(
      friction.map(({ event, properties }) => ({ event, properties })),
    ).toEqual([
      {
        event: "$dead_click",
        properties: {
          site_key: "scout-beta",
          tag: "p",
          $current_url: "https://beta.scout-for-lol.com/pricing",
          $pathname: "/pricing",
        },
      },
      {
        event: "$rageclick",
        properties: {
          site_key: "scout-beta",
          tag: "p",
          $current_url: "https://beta.scout-for-lol.com/features",
          $pathname: "/features",
        },
      },
    ]);
    client.destroy();
  });

  it("lets beforeSend mask a private path from $current_url, as it does for page events", async () => {
    const browser = createFakeBrowserEnv({
      href: "https://scout-for-lol.com/app/g/123456789012345678",
    });
    const client = createAnalyticsBrowserClient({
      siteKey: "scout-prod",
      writeToken: "tok-1",
      ingestHost: "https://analytics.sjer.red",
      capturePageview: false,
      beforeSend: (event) => {
        if (typeof event.properties["$current_url"] === "string") {
          event.properties["$current_url"] =
            "https://scout-for-lol.com/app/g/:guildId";
          event.properties["$pathname"] = "/app/g/:guildId";
        }
        return event;
      },
      env: browser.env,
    });

    browser.click(paragraph);
    browser.click(paragraph);
    browser.click(paragraph);
    await client.flush();

    const sent = browser.fetchCalls.flatMap((call) => call.body.batch);
    expect(sent.map(({ event }) => event)).toEqual(["$rageclick"]);
    expect(sent[0]?.properties?.["$pathname"]).toBe("/app/g/:guildId");
    expect(JSON.stringify(sent)).not.toContain("123456789012345678");
    client.destroy();
  });
});
