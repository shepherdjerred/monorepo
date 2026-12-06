import { describe, expect, it } from "vitest";
import {
  MAX_PROPERTY_KEY_LENGTH,
  MAX_PROPERTY_KEYS,
  MAX_PROPERTY_STRING_LENGTH,
  normalizeReferrerDomain,
} from "./normalize-helpers.ts";
import { normalizeNativeEvent, normalizePostHogEvent } from "./normalize.ts";

describe("normalize", () => {
  const allowedHosts = new Set(["scout-for-lol.com", "sjer.red"]);
  const hostToSiteKey = new Map([
    ["scout-for-lol.com", "scout-prod"],
    ["sjer.red", "sjer-red"],
  ]);

  it("normalizes native /v1/capture events with web vitals, GeoIP, and UA", () => {
    const result = normalizeNativeEvent(
      {
        event: "$web_vitals",
        distinctId: "anon_1",
        sessionId: "sess_1",
        insertId: "ins_1",
        host: "scout-for-lol.com",
        pathname: "/pricing",
        referrer: "https://www.google.com/search?q=scout",
        utmSource: "pinterest",
        utmCampaign: "camp_1",
        properties: {
          $web_vitals_LCP_value: 1420.5,
          $web_vitals_INP_value: 72,
          $web_vitals_CLS_value: 0.04,
          $web_vitals_FCP_value: 810,
        },
      },
      {
        allowedHosts,
        hostToSiteKey,
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        geoHeaders: { cfIpCountry: "US", cfIpCity: "Seattle" },
      },
    );

    expect(result.status).toBe("accepted");
    if (result.status !== "accepted") return;
    expect(result.event.siteKey).toBe("scout-prod");
    expect(result.event.insertId).toBe("ins_1");
    expect(result.event.referrerDomain).toBe("www.google.com");
    expect(result.event.lcpMs).toBe(1420.5);
    expect(result.event.inpMs).toBe(72);
    expect(result.event.cls).toBe(0.04);
    expect(result.event.fcpMs).toBe(810);
    expect(result.event.countryCode).toBe("US");
    expect(result.event.city).toBe("Seattle");
    expect(result.event.browser).toBe("Chrome");
    expect(result.event.os).toBe("macOS");
    expect(result.event.deviceType).toBe("desktop");
  });

  it("drops localhost and disallowed hosts in prod web stage", () => {
    const localDrop = normalizeNativeEvent(
      {
        event: "$pageview",
        distinctId: "u1",
        host: "localhost:5173",
        stage: "prod",
      },
      { allowedHosts },
    );
    expect(localDrop).toEqual({
      status: "dropped",
      reason: "dev_host_in_prod",
    });

    const foreignDrop = normalizeNativeEvent(
      {
        event: "$pageview",
        distinctId: "u1",
        host: "evil.example.com",
        stage: "prod",
      },
      { allowedHosts },
    );
    expect(foreignDrop).toEqual({
      status: "dropped",
      reason: "disallowed_host",
    });
  });

  it("strips text/href/label keys on friction events ($rageclick / $dead_click)", () => {
    const result = normalizeNativeEvent(
      {
        event: "$rageclick",
        distinctId: "u1",
        host: "scout-for-lol.com",
        pathname: "/pricing",
        properties: {
          selector: "button[data-cta='install']",
          text: "Secret button text",
          href: "https://private.example/token=abc",
          label: "My email",
          aria_label: "Sensitive aria",
          click_count: 5,
        },
      },
      { allowedHosts, hostToSiteKey },
    );

    expect(result.status).toBe("accepted");
    if (result.status !== "accepted") return;
    expect(result.event.properties).toEqual({
      selector: "button[data-cta='install']",
      click_count: 5,
    });
  });

  it("enforces property bounds (max keys, key length, string length, depth <= 2)", () => {
    const hugeProps: Record<string, unknown> = {};
    for (let i = 0; i < 80; i += 1) {
      hugeProps[`key_${String(i).padStart(2, "0")}_${"k".repeat(80)}`] =
        "x".repeat(2000);
    }
    hugeProps["deep"] = { a: { b: { c: "too_deep" } } };

    const result = normalizeNativeEvent(
      {
        event: "custom_ev",
        distinctId: "u1",
        source: "backend",
        properties: hugeProps,
      },
      {},
    );
    expect(result.status).toBe("accepted");
    if (result.status !== "accepted") return;

    const keys = Object.keys(result.event.properties);
    expect(keys.length).toBeLessThanOrEqual(MAX_PROPERTY_KEYS);
    for (const k of keys) {
      expect(k.length).toBeLessThanOrEqual(MAX_PROPERTY_KEY_LENGTH);
      const val = result.event.properties[k];
      if (typeof val === "string") {
        expect(val.length).toBeLessThanOrEqual(MAX_PROPERTY_STRING_LENGTH);
      }
    }
  });

  it("normalizes PostHog $identify and event_id -> insertId", () => {
    const identify = normalizePostHogEvent({
      event: "$identify",
      distinct_id: "discord_42",
      properties: {
        $anon_distinct_id: "anon_99",
        event_id: "evt_dedupe_1",
        $set: { plan: "pro" },
        $set_once: { initial_utm: "pinterest" },
      },
    });

    expect(identify.status).toBe("accepted");
    if (identify.status !== "accepted") return;
    expect(identify.event.insertId).toBe("evt_dedupe_1");
    expect(identify.personAction).toMatchObject({
      kind: "identify",
      distinctId: "discord_42",
      anonymousDistinctId: "anon_99",
      setProperties: { plan: "pro" },
      setOnceProperties: { initial_utm: "pinterest" },
    });
  });
});

describe("normalize referrer domains", () => {
  const allowedHosts = new Set(["scout-for-lol.com", "sjer.red"]);
  const hostToSiteKey = new Map([
    ["scout-for-lol.com", "scout-prod"],
    ["sjer.red", "sjer-red"],
  ]);

  it("reads $referrer_domain emitted by @shepherdjerred/analytics-client into referrerDomain", () => {
    const nativeRes = normalizeNativeEvent(
      {
        event: "$pageview",
        distinctId: "anon_browser_1",
        host: "sjer.red",
        pathname: "/blog/homelab",
        properties: {
          $referrer_domain: "ChatGPT.com",
          utm_source: "chatgpt.com",
        },
      },
      { allowedHosts, hostToSiteKey },
    );

    expect(nativeRes.status).toBe("accepted");
    if (nativeRes.status !== "accepted") return;
    expect(nativeRes.event.referrerDomain).toBe("chatgpt.com");
    expect(nativeRes.event.utmSource).toBe("chatgpt.com");

    const explicitPrecedence = normalizeNativeEvent(
      {
        event: "$pageview",
        distinctId: "anon_browser_2",
        host: "sjer.red",
        pathname: "/",
        referrerDomain: "perplexity.ai",
        properties: {
          $referrer_domain: "chatgpt.com",
          $referring_domain: "claude.ai",
        },
      },
      { allowedHosts, hostToSiteKey },
    );
    expect(explicitPrecedence.status).toBe("accepted");
    if (explicitPrecedence.status !== "accepted") return;
    expect(explicitPrecedence.event.referrerDomain).toBe("perplexity.ai");

    const referringFallback = normalizeNativeEvent(
      {
        event: "$pageview",
        distinctId: "anon_browser_3",
        host: "sjer.red",
        pathname: "/",
        properties: {
          $referring_domain: "claude.ai",
        },
      },
      { allowedHosts, hostToSiteKey },
    );
    expect(referringFallback.status).toBe("accepted");
    if (referringFallback.status !== "accepted") return;
    expect(referringFallback.event.referrerDomain).toBe("claude.ai");

    const posthogRes = normalizePostHogEvent({
      event: "$pageview",
      distinct_id: "anon_ph_1",
      properties: {
        $host: "sjer.red",
        $referrer_domain: "perplexity.ai",
      },
    });
    expect(posthogRes.status).toBe("accepted");
    if (posthogRes.status !== "accepted") return;
    expect(posthogRes.event.referrerDomain).toBe("perplexity.ai");
  });

  it("normalizes referrer domains consistently on read", () => {
    expect(normalizeReferrerDomain("  WWW.ChatGPT.com:443  ")).toBe(
      "chatgpt.com",
    );
    expect(normalizeReferrerDomain("$direct")).toBeNull();
    expect(normalizeReferrerDomain("   ")).toBeNull();
    expect(normalizeReferrerDomain(null)).toBeNull();
    expect(normalizeReferrerDomain("gemini.google.com")).toBe(
      "gemini.google.com",
    );
  });
});
