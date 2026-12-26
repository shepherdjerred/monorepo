import { describe, expect, it } from "vitest";
import { z } from "zod";
import { sweepStormStaffRecords } from "./storm-staff-retention.ts";

const page = (
  values: Partial<{
    mode: string;
    expired: number;
    kept: number;
    deleted: number;
    oldest: string | null;
    newest: string | null;
    nextCursor: string | null;
  }>,
) => ({
  mode: "delete",
  cutoffDay: "2026-11-25",
  expired: 0,
  kept: 0,
  deleted: 0,
  oldest: null,
  newest: null,
  nextCursor: null,
  ...values,
});

function sweep(responses: Response[], resumed?: unknown) {
  const requests: { url: string; auth: string | null; body: unknown }[] = [];
  const heartbeats: unknown[] = [];
  const pauses: number[] = [];
  const result = sweepStormStaffRecords({
    env: {
      STORM_STATS_INGEST_URL: "http://stats.internal:7422",
      STORM_STATS_INGEST_TOKEN: "test-token",
    },
    fetchFn: Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        requests.push({
          url: input instanceof Request ? input.url : String(input),
          auth: new Headers(init?.headers).get("authorization"),
          body: JSON.parse(z.string().parse(init?.body)),
        });
        const response = responses.shift();
        if (response === undefined) throw new Error("Unexpected request");
        return response;
      },
      { preconnect: fetch.preconnect },
    ),
    resumed,
    heartbeat: (progress) => heartbeats.push(progress),
    pause: async (milliseconds) => pauses.push(milliseconds),
  });
  return { result, requests, heartbeats, pauses };
}

describe("Storm staff record retention", () => {
  it("follows pages under one cutoff, pausing between them, and adds up counts", async () => {
    const run = sweep([
      Response.json(
        page({
          expired: 3,
          kept: 1,
          deleted: 3,
          oldest: "2026-11-02T00:00:00.000Z",
          newest: "2026-11-20T00:00:00.000Z",
          nextCursor: "player-cursor",
        }),
      ),
      Response.json(
        page({
          expired: 2,
          deleted: 2,
          oldest: "2026-10-17T00:00:00.000Z",
          newest: "2026-11-19T00:00:00.000Z",
        }),
      ),
    ]);
    expect(await run.result).toEqual({
      mode: "delete",
      cutoffDay: "2026-11-25",
      expired: 5,
      kept: 1,
      deleted: 5,
      oldest: "2026-10-17T00:00:00.000Z",
      newest: "2026-11-20T00:00:00.000Z",
    });
    expect(run.requests).toEqual([
      {
        url: "http://stats.internal:7422/api/v1/staff-records/retention",
        auth: "Bearer test-token",
        body: { cutoffDay: null, cursor: null },
      },
      {
        url: "http://stats.internal:7422/api/v1/staff-records/retention",
        auth: "Bearer test-token",
        body: { cutoffDay: "2026-11-25", cursor: "player-cursor" },
      },
    ]);
    expect(run.pauses).toHaveLength(1);
    expect(JSON.stringify(run.heartbeats)).not.toContain("player-cursor");
  });

  it("keeps the first attempt's cutoff and deleted count on a retry", async () => {
    const run = sweep([Response.json(page({ expired: 4, deleted: 4 }))], {
      cutoffDay: "2026-11-24",
      deleted: 500,
    });
    expect(await run.result).toMatchObject({ deleted: 504 });
    expect(run.requests[0]?.body).toEqual({
      cutoffDay: "2026-11-24",
      cursor: null,
    });
  });

  it("retries an outage but not a refusal", async () => {
    await expect(
      sweep([new Response("", { status: 503 })]).result,
    ).rejects.not.toHaveProperty("nonRetryable");
    await expect(
      sweep([new Response("", { status: 401 })]).result,
    ).rejects.toHaveProperty("nonRetryable", true);
  });
});
