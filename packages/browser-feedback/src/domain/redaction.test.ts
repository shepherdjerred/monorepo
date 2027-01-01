import { describe, expect, test } from "vitest";
import {
  mergeNetworkEntries,
  redactHeaders,
  redactText,
  redactTraceBundle,
  redactUrl,
} from "./redaction.ts";
import type { NetworkEntry, TraceBundle } from "./schemas.ts";

describe("redaction", () => {
  test("redacts sensitive query parameters and URL credentials", () => {
    const clean = redactUrl(
      "https://user:pass123@ts-mc.net/api/login?token=abc999&page=2&api_key=xyz&safe=ok",
    );
    expect(clean).not.toContain("pass123");
    expect(clean).not.toContain("abc999");
    expect(clean).not.toContain("xyz");
    expect(clean).toContain("page=2");
    expect(clean).toContain("safe=ok");
  });

  test("redacts bearer tokens, JWTs, provider keys, and inline secret pairs", () => {
    const fakeJwt = [
      "eyJhbGciOiJIUzI1NiJ9",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
      "signature12345",
    ].join(".");
    const fakeGhToken = ["ghp", "1234567890abcdef1234"].join("_");
    const sample = `Authorization: Bearer supersecretvalue123 jwt=${fakeJwt} key=${fakeGhToken} password=hunter2`;
    const scrubbed = redactText(sample);
    expect(scrubbed).not.toContain("supersecretvalue123");
    expect(scrubbed).not.toContain("signature12345");
    expect(scrubbed).not.toContain(fakeGhToken);
    expect(scrubbed).not.toContain("hunter2");
    expect(scrubbed).toContain("[REDACTED]");
  });

  test("redacts sensitive HTTP headers case-insensitively", () => {
    const scrubbed = redactHeaders({
      Authorization: "Bearer topsecret123456",
      Cookie: "sid=secret",
      "Content-Type": "application/json",
    });
    expect(scrubbed["Authorization"]).toBe("[REDACTED]");
    expect(scrubbed["Cookie"]).toBe("[REDACTED]");
    expect(scrubbed["Content-Type"]).toBe("application/json");
  });

  test("merges webRequest and fetch entries without duplicating and keeps error snippet", () => {
    const primary: NetworkEntry[] = [
      {
        id: "wr-1",
        timestamp: "2026-12-31T20:00:00.000Z",
        url: "https://streambot.sjer.red/api/play?token=secret123",
        method: "POST",
        statusCode: 500,
        type: "xmlhttprequest",
        durationMs: 120,
        failed: true,
        source: "webRequest",
      },
    ];
    const secondary: NetworkEntry[] = [
      {
        id: "fetch-1",
        timestamp: "2026-12-31T20:00:00.500Z",
        url: "https://streambot.sjer.red/api/play?token=secret123",
        method: "POST",
        statusCode: 500,
        type: "fetch",
        durationMs: 125,
        failed: true,
        responseSnippet: '{"error":"Upstream failed","secret":"hide-me"}',
        source: "fetch",
      },
    ];
    const merged = mergeNetworkEntries(primary, secondary);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.url).not.toContain("secret123");
    expect(merged[0]?.responseSnippet).toContain("Upstream failed");
    expect(merged[0]?.responseSnippet).not.toContain("hide-me");
  });

  test("does not merge failed requests with succeeding requests to the same URL", () => {
    const primary: NetworkEntry[] = [
      {
        id: "wr-err",
        timestamp: "2026-12-31T20:00:00.000Z",
        url: "https://sjer.red/_astro/font.woff2",
        method: "GET",
        statusCode: null,
        error: "net::ERR_CONNECTION_RESET",
        type: "font",
        durationMs: 2,
        failed: true,
        source: "webRequest",
      },
    ];
    const secondary: NetworkEntry[] = [
      {
        id: "perf-ok",
        timestamp: "2026-12-31T20:00:00.040Z",
        url: "https://sjer.red/_astro/font.woff2",
        method: "GET",
        statusCode: 200,
        type: "font",
        durationMs: 40,
        failed: false,
        source: "performance",
      },
    ];
    const merged = mergeNetworkEntries(primary, secondary);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.failed).toBe(true);
    expect(merged[0]?.statusCode).toBeNull();
    expect(merged[1]?.failed).toBe(false);
    expect(merged[1]?.statusCode).toBe(200);
  });

  test("redacts full trace bundle including clicked element text", () => {
    const bundle: TraceBundle = {
      version: 1,
      capturedAt: "2026-12-31T20:00:00.000Z",
      page: {
        url: "https://hub.tailnet-1a49.ts.net/?session_token=secret999",
        title: "Hub",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        scroll: { x: 0, y: 0 },
        userAgent: "Chrome",
        colorScheme: "dark",
        timezone: "UTC",
        capturedAt: "2026-12-31T20:00:00.000Z",
        clickedElement: {
          selector: "#token-box",
          tagName: "div",
          textSnippet: "Bearer abcdefghijklmnop",
        },
      },
      console: [
        {
          timestamp: "2026-12-31T20:00:00.000Z",
          level: "error",
          message: "Failed with api_key=mysecretvalue",
        },
      ],
      network: [],
    };
    const clean = redactTraceBundle(bundle);
    expect(clean.page.url).not.toContain("secret999");
    expect(clean.page.clickedElement?.textSnippet).not.toContain(
      "abcdefghijklmnop",
    );
    expect(clean.console[0]?.message).not.toContain("mysecretvalue");
  });
});
