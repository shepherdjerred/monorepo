import { ScheduleOverlapPolicy } from "@temporalio/client";
import { describe, expect, test } from "vitest";
import { EARLY_SCHEDULES } from "#schedules/schedule-definitions-early.ts";
import { buildScheduleState } from "#schedules/schedule-state.ts";
import { triggerOrangeRankSnapshotWithDeps } from "./orange.ts";

describe("triggerOrangeRankSnapshotWithDeps", () => {
  test("calls ORANGE_INTERNAL_URL/internal/trpc/snapshot.run with bearer token and parses summary", async () => {
    const seen: {
      readonly url: string;
      readonly method: string | undefined;
      readonly authorization: string | null;
    }[] = [];
    const expected = {
      skippedByFlag: false,
      fetched: 60,
      upserted: 58,
      frontPageCount: 30,
      backfilled: 4,
    };
    const result = await triggerOrangeRankSnapshotWithDeps({
      env: {
        ORANGE_INTERNAL_URL:
          "http://orange-internal.orange.svc.cluster.local:7451/",
        ORANGE_MACHINE_TOKEN: "synthetic-orange-token",
      },
      fetchImpl: (input, init) => {
        seen.push({
          url:
            input instanceof Request
              ? input.url
              : input instanceof URL
                ? input.href
                : input,
          method: init?.method,
          authorization: new Headers(init?.headers).get("authorization"),
        });
        return Promise.resolve(Response.json({ result: { data: expected } }));
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(
      "http://orange-internal.orange.svc.cluster.local:7451/internal/trpc/snapshot.run",
    );
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.authorization).toBe("Bearer synthetic-orange-token");
    expect(result).toEqual(expected);
  });

  test("fails when ORANGE_INTERNAL_URL is missing", async () => {
    await expect(
      triggerOrangeRankSnapshotWithDeps({
        env: { ORANGE_MACHINE_TOKEN: "synthetic-orange-token" },
      }),
    ).rejects.toThrow(
      "ORANGE_INTERNAL_URL is required for triggerOrangeRankSnapshot",
    );
  });

  test("fails when ORANGE_MACHINE_TOKEN is missing", async () => {
    await expect(
      triggerOrangeRankSnapshotWithDeps({
        env: {
          ORANGE_INTERNAL_URL:
            "http://orange-internal.orange.svc.cluster.local:7451",
        },
      }),
    ).rejects.toThrow(
      "ORANGE_MACHINE_TOKEN is required for triggerOrangeRankSnapshot",
    );
  });

  test("fails when snapshot endpoint returns non-2xx HTTP status", async () => {
    await expect(
      triggerOrangeRankSnapshotWithDeps({
        env: {
          ORANGE_INTERNAL_URL:
            "http://orange-internal.orange.svc.cluster.local:7451",
          ORANGE_MACHINE_TOKEN: "synthetic-orange-token",
        },
        fetchImpl: () =>
          Promise.resolve(new Response("Unauthorized", { status: 401 })),
      }),
    ).rejects.toThrow("orange snapshot.run returned HTTP 401: Unauthorized");
  });

  test("declares orange-rank-snapshot schedule on 5-minute cadence unpaused after activation", () => {
    const retiredNote =
      "Awaiting orange/prod activation, ORANGE_MACHINE_TOKEN, and compatible worker";
    const schedule = EARLY_SCHEDULES.find(
      (item) => item.id === "orange-rank-snapshot",
    );
    expect(schedule).toMatchObject({
      id: "orange-rank-snapshot",
      workflowType: "runOrangeRankSnapshotWorkflow",
      args: [],
      timing: {
        kind: "interval",
        every: "5 minutes",
      },
      overlap: ScheduleOverlapPolicy.SKIP,
      catchupWindow: "5 minutes",
      workflowExecutionTimeout: "5 minutes",
      retiredPauseNotes: [retiredNote],
    });
    expect(
      schedule === undefined
        ? undefined
        : buildScheduleState(schedule, {}, { paused: true, note: retiredNote }),
    ).toEqual({
      paused: false,
    });
  });
});
