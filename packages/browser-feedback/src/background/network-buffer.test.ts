import { describe, expect, test } from "vitest";
import { TabNetworkBuffer } from "./network-buffer.ts";

describe("TabNetworkBuffer", () => {
  test("tracks request durations, redacts URLs, marks failures, and clears on tab close", () => {
    const buffer = new TabNetworkBuffer();
    buffer.recordStart({
      requestId: "r1",
      tabId: 7,
      url: "https://ts-mc.net/api/stats?token=supersecret",
      method: "get",
      type: "xmlhttprequest",
      timeStamp: 1000,
    });
    buffer.recordComplete({
      requestId: "r1",
      tabId: 7,
      url: "https://ts-mc.net/api/stats?token=supersecret",
      method: "get",
      type: "xmlhttprequest",
      statusCode: 500,
      statusLine: "HTTP/2 500",
      timeStamp: 1245,
    });

    const entries = buffer.entriesForTab(7);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.method).toBe("GET");
    expect(entries[0]?.durationMs).toBe(245);
    expect(entries[0]?.failed).toBe(true);
    expect(entries[0]?.url).not.toContain("supersecret");

    buffer.clearTab(7);
    expect(buffer.entriesForTab(7)).toEqual([]);
  });

  test("records network error occurrences without status codes", () => {
    const buffer = new TabNetworkBuffer();
    buffer.recordStart({
      requestId: "r2",
      tabId: 9,
      url: "https://scout-for-lol.com/api/matches",
      method: "POST",
      type: "fetch",
      timeStamp: 2000,
    });
    buffer.recordError({
      requestId: "r2",
      tabId: 9,
      url: "https://scout-for-lol.com/api/matches",
      method: "POST",
      type: "fetch",
      error: "net::ERR_CONNECTION_REFUSED",
      timeStamp: 2050,
    });

    const [entry] = buffer.entriesForTab(9);
    expect(entry?.statusCode).toBeNull();
    expect(entry?.failed).toBe(true);
    expect(entry?.error).toBe("net::ERR_CONNECTION_REFUSED");
    expect(entry?.durationMs).toBe(50);
  });

  test("ignores benign Chrome internal net::ERR_CACHE_MISS pre-probes", () => {
    const buffer = new TabNetworkBuffer();
    buffer.recordStart({
      requestId: "r-cache",
      tabId: 11,
      url: "https://sjer.red/_astro/font.woff2",
      method: "GET",
      type: "font",
      timeStamp: 3000,
    });
    buffer.recordError({
      requestId: "r-cache",
      tabId: 11,
      url: "https://sjer.red/_astro/font.woff2",
      method: "GET",
      type: "font",
      error: "net::ERR_CACHE_MISS",
      timeStamp: 3001,
    });

    expect(buffer.entriesForTab(11)).toEqual([]);
  });
});
