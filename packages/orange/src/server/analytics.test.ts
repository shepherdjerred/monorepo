import { describe, expect, test } from "vitest";
import type {
  AnalyticsNodeClient,
  NodeCaptureInput,
} from "@shepherdjerred/analytics-client/node";
import {
  createOrangeServerAnalytics,
  NOOP_ORANGE_ANALYTICS,
} from "./analytics.ts";

describe("OrangeServerAnalytics", () => {
  const hmacKey = Buffer.alloc(32, 0x55);

  test("returns a no-op client when ingest credentials are absent", async () => {
    const analytics = createOrangeServerAnalytics({
      ingestUrl: undefined,
      siteKey: "orange",
      writeToken: undefined,
      hmacKey,
    });
    expect(analytics).toBe(NOOP_ORANGE_ANALYTICS);
    analytics.trackLogin("acct-1", "password");
    analytics.trackProxyWrite("acct-1", "vote", "ok");
    await analytics.flush();
    await analytics.shutdown();
  });

  test("hashes account distinct IDs and emits structured server events", async () => {
    const events: NodeCaptureInput[] = [];
    let shutdownCalled = false;
    const mockClient: AnalyticsNodeClient = {
      capture: (input) => {
        events.push(input);
      },
      flush: () => Promise.resolve(),
      shutdown: async () => {
        shutdownCalled = true;
      },
    };

    const analytics = createOrangeServerAnalytics({
      ingestUrl: "http://analytics-ingest.analytics.svc.cluster.local:7461",
      siteKey: "orange",
      writeToken: "sjw_test",
      hmacKey,
      client: mockClient,
    });

    analytics.trackLogin("acct-secret-id", "password");
    analytics.trackProxyWrite("acct-secret-id", "vote", "circuit_open");
    analytics.trackRankSnapshot({
      skippedByFlag: false,
      fetched: 100,
      upserted: 100,
      frontPageCount: 30,
      backfilled: 0,
    });
    await analytics.shutdown();

    expect(shutdownCalled).toBe(true);
    expect(events.map((e) => e.event)).toEqual([
      "orange:auth_login",
      "orange:proxy_write",
      "orange:proxy_circuit_open",
      "orange:rank_snapshot_completed",
    ]);
    const loginEvent = events[0];
    expect(loginEvent?.distinctId).toMatch(/^orange-acct:[\da-f]{24}$/u);
    expect(loginEvent?.distinctId).not.toContain("acct-secret-id");
    expect(events[1]?.distinctId).toBe(loginEvent?.distinctId);
    expect(events[2]?.distinctId).toBe("orange-system");
    expect(events[3]?.properties).toEqual({
      skipped_by_flag: false,
      fetched: 100,
      upserted: 100,
      front_page_count: 30,
      backfilled: 0,
    });
  });
});
