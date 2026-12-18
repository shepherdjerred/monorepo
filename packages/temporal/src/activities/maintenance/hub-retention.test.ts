import { describe, expect, it } from "vitest";
import { purgeHubRetention } from "./hub-retention.ts";
import { triggerStarlightKarmaRecap } from "./starlight-karma-recap.ts";

describe("hub retention & starlight karma recap activities", () => {
  it("posts bearer-authenticated retention purge to Hub", async () => {
    let seenUrl = "";
    let seenAuth = "";
    const result = await purgeHubRetention({
      env: {
        OPS_INGEST_TOKEN: "test-token",
        OPS_HUB_URL: "http://hub.internal:7341/",
      },
      fetchFn: Object.assign(
        (input: string | URL | Request, init?: RequestInit) => {
          seenUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          seenAuth = new Headers(init?.headers).get("authorization") ?? "";
          return Promise.resolve(
            Response.json({
              result: { data: { webhookDeliveries: 3, snapshotRuns: 1 } },
            }),
          );
        },
        { preconnect: fetch.preconnect },
      ),
    });

    expect(seenUrl).toBe("http://hub.internal:7341/trpc/retention.purge");
    expect(seenAuth).toBe("Bearer test-token");
    expect(result).toEqual({ webhookDeliveries: 3, snapshotRuns: 1 });
  });

  it("handles 503 not_ready from Starlight Karma Bot gracefully", async () => {
    const result = await triggerStarlightKarmaRecap({
      env: { STARLIGHT_KARMA_BOT_URL: "http://starlight.internal:8000" },
      fetchFn: Object.assign(
        () =>
          Promise.resolve(
            Response.json({ status: "not_ready", ran: false }, { status: 503 }),
          ),
        { preconnect: fetch.preconnect },
      ),
    });

    expect(result).toEqual({ status: "not_ready", ran: false });
  });
});
