import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CLIENT_BUILD_NUMBER,
  DISCORD_WEB_ORIGIN,
  buildClientProperties,
  buildDiscordRestHeaders,
  buildGatewayUpgradeHeaders,
  buildMinimalDiscordHeaders,
  clearBuildNumberCache,
  encodeSuperProperties,
  resolveLiveClientBuildNumber,
} from "./fingerprint.ts";

describe("fingerprint & build number resolution", () => {
  beforeEach(() => {
    clearBuildNumberCache();
  });

  it("builds coherent Chrome Web client properties and base64 X-Super-Properties", () => {
    const props = buildClientProperties(701_234, {
      launchId: "launch-1",
      launchSignature: "sig-1",
      heartbeatSessionId: "hb-1",
    });

    expect(props).toMatchObject({
      os: "Linux",
      browser: "Chrome",
      device: "",
      device_model_name: "",
      system_locale: "en-US",
      has_client_mods: false,
      browser_version: "156.0.0.0",
      release_channel: "stable",
      client_build_number: 701_234,
      client_event_source: null,
      client_launch_id: "launch-1",
      launch_signature: "sig-1",
      client_heartbeat_session_id: "hb-1",
      client_app_state: "focused",
    });
    expect(props.browser_user_agent).toContain("Chrome/156.0.0.0");

    const encoded = encodeSuperProperties(props);
    expect(JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))).toEqual(
      props,
    );

    const wsHeaders = buildGatewayUpgradeHeaders(props);
    expect(wsHeaders).toEqual({
      "Accept-Language": "en-US,en;q=0.9",
      "Cache-Control": "no-cache",
      Origin: DISCORD_WEB_ORIGIN,
      Pragma: "no-cache",
      "User-Agent": props.browser_user_agent,
    });

    const restHeaders = buildDiscordRestHeaders({
      properties: props,
      token: "tok-123",
      contentType: "application/json",
    });
    expect(restHeaders["Authorization"]).toBe("tok-123");
    expect(restHeaders["X-Discord-TC"]).toBe("sl-v1");
    expect(restHeaders["Content-Type"]).toBe("application/json");
    expect(restHeaders["Origin"]).toBe(DISCORD_WEB_ORIGIN);
    expect(restHeaders["X-Super-Properties"]).toBe(encoded);
    expect(restHeaders["User-Agent"]).toBe(props.browser_user_agent);
    expect(restHeaders["Sec-CH-UA"]).toContain('"Google Chrome"');

    const unauthHeaders = buildDiscordRestHeaders({ properties: props });
    expect(unauthHeaders["Authorization"]).toBeUndefined();
    expect(unauthHeaders["X-Discord-TC"]).toBeUndefined();
    expect(unauthHeaders["Content-Type"]).toBeUndefined();
  });

  it("supports explicit non-Chrome browser profiles without Chromium client hints", () => {
    const safariProps = buildClientProperties(700_817, { profile: "safari" });
    expect(safariProps.browser).toBe("Safari");
    expect(safariProps.os).toBe("Mac OS X");
    const safariHeaders = buildDiscordRestHeaders({
      properties: safariProps,
      profile: "safari",
    });
    expect(safariHeaders["Sec-CH-UA"]).toBeUndefined();

    const desktopProps = buildClientProperties(700_817, {
      profile: "discord_desktop",
    });
    expect(desktopProps.browser).toBe("Discord Client");
    expect(desktopProps.client_version).toBeDefined();
    expect(desktopProps.native_build_number).toBeGreaterThan(0);
  });

  it("builds minimal safe REST headers with no X-Super-Properties or client hints", () => {
    const minimal = buildMinimalDiscordHeaders({
      token: "tok-safe",
      contentType: "application/json",
    });
    expect(minimal["Authorization"]).toBe("tok-safe");
    expect(minimal["Content-Type"]).toBe("application/json");
    expect(minimal["X-Super-Properties"]).toBeUndefined();
    expect(minimal["Sec-CH-UA"]).toBeUndefined();
    expect(minimal["Origin"]).toBeUndefined();
  });

  it("scrapes live buildNumber from /login -> assets/web.<hash>.js and caches it", async () => {
    let now = 1_000_000;
    const fetchMock = vi.fn((url: string): Promise<Response> => {
      if (url === "https://discord.com/login") {
        return Promise.resolve(
          new Response(
            '<script src="/assets/web.abc123def456.js" defer></script>',
            { status: 200 },
          ),
        );
      }
      if (url === "https://discord.com/assets/web.abc123def456.js") {
        return Promise.resolve(
          new Response('...GLOBAL_ENV={buildNumber:"712345"}...', {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });

    const first = await resolveLiveClientBuildNumber({
      fetchImpl: fetchMock,
      now: () => now,
    });
    expect(first).toBe(712_345);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Cached within TTL
    now += 60_000;
    const second = await resolveLiveClientBuildNumber({
      fetchImpl: fetchMock,
      now: () => now,
    });
    expect(second).toBe(712_345);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to DEFAULT_CLIENT_BUILD_NUMBER and calls onFallback when scraping fails", async () => {
    const onFallback = vi.fn();
    const fetchMock = vi.fn((): Promise<Response> =>
      Promise.resolve(new Response("unavailable", { status: 503 })),
    );

    const resolved = await resolveLiveClientBuildNumber({
      fetchImpl: fetchMock,
      onFallback,
    });

    expect(resolved).toBe(DEFAULT_CLIENT_BUILD_NUMBER);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });
});
