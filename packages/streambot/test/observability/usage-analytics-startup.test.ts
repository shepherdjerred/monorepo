import { describe, expect, test } from "vitest";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import { usageAnalyticsTransport } from "@shepherdjerred/streambot/observability/product-analytics.ts";

describe("usage analytics startup", () => {
  test("refuses an enabled flag with no analytics destination", () => {
    const config = loadConfig({
      BOT_TOKEN: "fixture",
      USER_TOKENS: "fixture",
      VIDEOS_DIR: "/videos",
    });
    expect(config.analytics.enabled).toBe(true);
    expect(config.analytics.destination).toBeUndefined();
    expect(() => usageAnalyticsTransport(config.analytics)).toThrow(
      "Usage analytics is enabled but ANALYTICS_WRITE_TOKEN and ANALYTICS_INGEST_URL are not set",
    );
  });

  test("an explicit off starts without an analytics destination", () => {
    const config = loadConfig({
      BOT_TOKEN: "fixture",
      USER_TOKENS: "fixture",
      VIDEOS_DIR: "/videos",
      USAGE_ANALYTICS_ENABLED: "false",
    });
    expect(config.analytics.enabled).toBe(false);
    expect(config.analytics.destination).toBeUndefined();
    expect(() => usageAnalyticsTransport(config.analytics)).not.toThrow();
  });
});
