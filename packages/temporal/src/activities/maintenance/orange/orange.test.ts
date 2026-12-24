import { ScheduleOverlapPolicy } from "@temporalio/client";
import { describe, expect, test } from "vitest";
import { EARLY_SCHEDULES } from "#schedules/schedule-definitions-early.ts";
import { buildScheduleState } from "#schedules/schedule-state.ts";
import { triggerOrangeRankSnapshotWithDeps } from "./orange.ts";

const BASE_ENV = {
  ORANGE_INTERNAL_URL: "http://orange-internal.orange.svc.cluster.local:7451/",
  ORANGE_MACHINE_TOKEN: "synthetic-orange-token",
};

const SNAPSHOT_SUMMARY = {
  skippedByFlag: false,
  fetched: 60,
  upserted: 58,
  frontPageCount: 30,
  backfilled: 4,
};

const CATEGORIZATION_SUMMARY = {
  skippedByFlag: false,
  skippedByBudget: false,
  customPausedByBudget: false,
  scannedStories: 30,
  enrichedStories: 6,
  evaluatedStories: 12,
  scoresWritten: 84,
  estimatedUsd: 0.014,
};

function requestUrl(input: string | URL | Request): string {
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.href;
  return input;
}

describe("triggerOrangeRankSnapshotWithDeps", () => {
  test("calls snapshot.run then categorization.run with bearer token and parses both summaries", async () => {
    const seen: {
      readonly url: string;
      readonly method: string | undefined;
      readonly authorization: string | null;
    }[] = [];
    const warnings: string[] = [];

    const result = await triggerOrangeRankSnapshotWithDeps({
      env: BASE_ENV,
      warn: (message) => {
        warnings.push(message);
      },
      fetchImpl: (input, init) => {
        const url = requestUrl(input);
        seen.push({
          url,
          method: init?.method,
          authorization: new Headers(init?.headers).get("authorization"),
        });
        if (url.endsWith("/internal/trpc/snapshot.run")) {
          return Promise.resolve(
            Response.json({ result: { data: SNAPSHOT_SUMMARY } }),
          );
        }
        return Promise.resolve(
          Response.json({ result: { data: CATEGORIZATION_SUMMARY } }),
        );
      },
    });

    expect(seen).toEqual([
      {
        url: "http://orange-internal.orange.svc.cluster.local:7451/internal/trpc/snapshot.run",
        method: "POST",
        authorization: "Bearer synthetic-orange-token",
      },
      {
        url: "http://orange-internal.orange.svc.cluster.local:7451/internal/trpc/categorization.run",
        method: "POST",
        authorization: "Bearer synthetic-orange-token",
      },
    ]);
    expect(warnings).toEqual([]);
    expect(result).toEqual({
      ...SNAPSHOT_SUMMARY,
      categorization: CATEGORIZATION_SUMMARY,
    });
  });

  test.each([
    {
      failure: "an HTTP error",
      respond: () =>
        Promise.resolve(
          new Response("LLM Gateway unavailable", { status: 503 }),
        ),
      message:
        "orange categorization.run returned HTTP 503: LLM Gateway unavailable",
    },
    {
      failure: "a timeout",
      respond: () => Promise.reject(new Error("The operation timed out")),
      message: "The operation timed out",
    },
  ])(
    "keeps the rank snapshot when categorization hits $failure",
    async ({ respond, message }) => {
      const warnings: string[] = [];
      const result = await triggerOrangeRankSnapshotWithDeps({
        env: BASE_ENV,
        warn: (warning) => {
          warnings.push(warning);
        },
        fetchImpl: (input) =>
          requestUrl(input).endsWith("/internal/trpc/snapshot.run")
            ? Promise.resolve(
                Response.json({ result: { data: SNAPSHOT_SUMMARY } }),
              )
            : respond(),
      });

      expect(result).toEqual({
        ...SNAPSHOT_SUMMARY,
        categorizationError: message,
      });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(message);
    },
  );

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

  test("fails when snapshot endpoint returns non-2xx HTTP status without calling categorization", async () => {
    const seenUrls: string[] = [];
    await expect(
      triggerOrangeRankSnapshotWithDeps({
        env: BASE_ENV,
        fetchImpl: (input) => {
          seenUrls.push(requestUrl(input));
          return Promise.resolve(new Response("Unauthorized", { status: 401 }));
        },
      }),
    ).rejects.toThrow("orange snapshot.run returned HTTP 401: Unauthorized");
    expect(seenUrls).toEqual([
      "http://orange-internal.orange.svc.cluster.local:7451/internal/trpc/snapshot.run",
    ]);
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
