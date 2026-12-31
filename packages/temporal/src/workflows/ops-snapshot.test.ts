import { describe, expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import { Worker } from "@temporalio/worker";
import { SOURCE_IDS } from "@shepherdjerred/ops-model/snapshot.ts";
import type {
  OpsCollectorOutcome,
  OpsPublishSummary,
} from "#activities/ops/ops-publish.ts";
import { buildRenovateFacet } from "#activities/ops/facets/renovate-facet.ts";
import {
  packCollectorOutcome,
  packRenovateOutcome,
  unpackCollectorOutcome,
  type OpsSnapshotTransportOutcome,
} from "#activities/ops/facets/renovate-snapshot-transport.ts";
import type { OpsSourceResult } from "#activities/ops/ops-types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  OPS_COLLECTORS,
  runOpsDigest,
  runOpsSnapshot,
} from "./ops-snapshot.ts";
import {
  runOpsCiDashboard,
  runOpsCiDashboardTimings,
} from "./ops/ci-dashboard.ts";
import {
  runWorkflowWithActivityWorker,
  setupWorkflowTestEnvironment,
} from "./test-support.ts";
import { workflowBundleFor } from "./testing/test-bundle.ts";

// Keep the worker entrypoints as URL literals so Knip can follow them.
const workflowPath = fileURLToPath(new URL("index.ts", import.meta.url));
const getEnvironment = setupWorkflowTestEnvironment();

const summary: OpsPublishSummary = {
  generatedAt: "2026-09-24T12:00:00.000Z",
  severity: "unknown",
  summary: "1 area needs attention",
  failedSources: ["tracker"],
  signals: 0,
  changes: 0,
};

function collectorActivities(
  attempts: Map<string, number>,
  options: { readonly includeLargeNonRenovatePayloads?: boolean } = {},
) {
  const entries: [string, () => unknown][] = [];
  for (const [source, name, packedName] of OPS_COLLECTORS) {
    const collect = (): OpsSourceResult => {
      attempts.set(source, (attempts.get(source) ?? 0) + 1);
      if (source === "tracker") {
        throw new Error("tracker: HTTP 401");
      }
      const signals =
        options.includeLargeNonRenovatePayloads === true
          ? Array.from({ length: 40 }, (_, index) => ({
              id: `${source}:signal:${String(index)}`,
              source,
              section: "platform" as const,
              kind: "state" as const,
              severity: "ok" as const,
              needsMe: false,
              title: `${source} signal ${String(index)}`,
              detail: `Structured telemetry summary ${"detail-payload ".repeat(120)}`,
              since: "2026-09-24T12:00:00.000Z",
            }))
          : [];
      return {
        status: {
          source,
          ok: true,
          observedAt: "2026-09-24T12:00:00.000Z",
          durationMs: 1,
        },
        signals,
        metrics: [],
        changes: [],
        ...(source === "renovate" ? { facets: { renovate } } : {}),
      };
    };
    entries.push([name, collect]);
    entries.push([packedName, () => packCollectorOutcome(source, collect())]);
    if (source === "renovate") {
      entries.push([
        "collectOpsRenovatePacked",
        () => packRenovateOutcome(collect()),
      ]);
    }
  }
  return Object.fromEntries(entries);
}

const renovate = {
  ...buildRenovateFacet({
    dashboard: null,
    openPullRequests: [],
    merged30d: [],
    now: new Date(summary.generatedAt),
  }),
  lookupWarnings: Array.from(
    { length: 1000 },
    (_, index) =>
      `Registry ${String(index)} ${"release-note detail ".repeat(120)}`,
  ),
};

describe("ops snapshot workflow", () => {
  test("the collector list covers every source exactly once", () => {
    expect(OPS_COLLECTORS.map(([source]) => source).toSorted()).toEqual(
      [...SOURCE_IDS].toSorted(),
    );
  });
  test("isolates a failing source and compresses all 17 collector outcomes well under Temporal's 512 KB warning threshold", async () => {
    const environment = getEnvironment();
    const attempts = new Map<string, number>();
    const published: OpsCollectorOutcome[][] = [];
    let packedInputBytes = 0;
    const result = await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.OPS,
      workflowPath,
      activities: {
        ...collectorActivities(attempts, {
          includeLargeNonRenovatePayloads: true,
        }),
        assembleAndPublishPackedOpsSnapshot: (input: {
          outcomes: OpsSnapshotTransportOutcome[];
        }) => {
          packedInputBytes = Buffer.byteLength(JSON.stringify(input));
          expect(packedInputBytes).toBeLessThan(200_000);
          expect(
            input.outcomes
              .filter((outcome) => outcome.ok)
              .every((outcome) => "resultGzip" in outcome),
          ).toBe(true);
          published.push(input.outcomes.map(unpackCollectorOutcome));
          return Promise.resolve(summary);
        },
      },
      execute: () =>
        environment.client.workflow.execute(runOpsSnapshot, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: `test-ops-snapshot-${crypto.randomUUID()}`,
        }),
    });
    expect(result).toEqual(summary);
    const outcomes = published[0] ?? [];
    expect(outcomes).toHaveLength(SOURCE_IDS.length);
    const unpackedBytes = Buffer.byteLength(JSON.stringify({ outcomes }));
    expect(unpackedBytes).toBeGreaterThan(2_097_152);
    expect(packedInputBytes).toBeLessThan(unpackedBytes / 10);
    const renovateOutcome = outcomes.find(
      (outcome) => outcome.source === "renovate",
    );
    expect(
      renovateOutcome?.ok && renovateOutcome.result.facets?.renovate,
    ).toEqual(renovate);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([
      { source: "tracker", ok: false, error: "tracker: HTTP 401" },
    ]);
    expect(attempts.get("tracker")).toBe(2);
    expect(attempts.get("alerts")).toBe(1);
    // New runs take the patched branch and collect traces.
    expect(attempts.get("traces")).toBe(1);
    expect(attempts.get("temporal")).toBe(1);
  }, 60_000);

  test("unpacks legacy Renovate-only packed outcomes and replays histories safely", async () => {
    const legacyOutcome = packRenovateOutcome({
      status: {
        source: "renovate",
        ok: true,
        observedAt: summary.generatedAt,
        durationMs: 1,
      },
      signals: [],
      metrics: [],
      changes: [],
      facets: { renovate },
    });
    const unpacked = unpackCollectorOutcome(legacyOutcome);
    expect(unpacked.ok && unpacked.result.facets?.renovate).toEqual(renovate);

    const environment = getEnvironment();
    const history = await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.OPS,
      workflowPath,
      activities: {
        ...collectorActivities(new Map()),
        assembleAndPublishPackedOpsSnapshot: () => Promise.resolve(summary),
      },
      execute: async () => {
        const handle = await environment.client.workflow.start(runOpsSnapshot, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: `test-ops-snapshot-replay-${crypto.randomUUID()}`,
        });
        await handle.result();
        return await handle.fetchHistory();
      },
    });
    await expect(
      Worker.runReplayHistory(
        { workflowBundle: await workflowBundleFor(workflowPath) },
        history,
      ),
    ).resolves.toBeUndefined();
  }, 60_000);

  test("a publish failure fails the run after bounded retries", async () => {
    const environment = getEnvironment();
    let publishAttempts = 0;
    await expect(
      runWorkflowWithActivityWorker(environment, {
        activityTaskQueue: TASK_QUEUES.OPS,
        workflowPath,
        activities: {
          ...collectorActivities(new Map()),
          assembleAndPublishPackedOpsSnapshot: () => {
            publishAttempts += 1;
            throw new Error("POST returned HTTP 503");
          },
        },
        execute: () =>
          environment.client.workflow.execute(runOpsSnapshot, {
            args: [],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: `test-ops-snapshot-fail-${crypto.randomUUID()}`,
          }),
      }),
    ).rejects.toThrow("Workflow execution failed");
    expect(publishAttempts).toBe(6);
  }, 60_000);
});

describe("ops digest workflow", () => {
  test("preserves the delivery result on the isolated ops queue", async () => {
    const environment = getEnvironment();
    const kinds: string[] = [];
    await expect(
      runWorkflowWithActivityWorker(environment, {
        activityTaskQueue: TASK_QUEUES.OPS,
        workflowPath,
        activities: {
          triggerOpsDigest: (kind: string) => {
            kinds.push(kind);
            return Promise.resolve({
              kind,
              periodKey: "daily:2026-09-24",
              status: "skipped",
              duplicate: true,
            });
          },
        },
        execute: () =>
          environment.client.workflow.execute(runOpsDigest, {
            args: [{ kind: "daily" }],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: `test-ops-digest-${crypto.randomUUID()}`,
          }),
      }),
    ).resolves.toEqual({
      kind: "daily",
      periodKey: "daily:2026-09-24",
      status: "skipped",
      duplicate: true,
    });
    expect(kinds).toEqual(["daily"]);
  }, 60_000);
});

describe("Hub CI scheduled workflows", () => {
  test.each([
    [runOpsCiDashboard, "collectAndPublishCiDashboard"],
    [runOpsCiDashboardTimings, "refreshCiDashboardTimings"],
  ] as const)(
    "runs %s on the isolated Ops queue",
    async (workflow, activity) => {
      const environment = getEnvironment();
      let calls = 0;
      await runWorkflowWithActivityWorker(environment, {
        activityTaskQueue: TASK_QUEUES.OPS,
        workflowPath,
        activities: {
          [activity]: () => {
            calls++;
          },
        },
        execute: () =>
          environment.client.workflow.execute(workflow, {
            args: [],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: `test-hub-ci-${crypto.randomUUID()}`,
          }),
      });
      expect(calls).toBe(1);
    },
    60_000,
  );

  test("runOpsCiDashboard retries a transient publish failure once", async () => {
    const environment = getEnvironment();
    let calls = 0;
    await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.OPS,
      workflowPath,
      activities: {
        collectAndPublishCiDashboard: () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("Hub restarting (503)");
          }
        },
      },
      execute: () =>
        environment.client.workflow.execute(runOpsCiDashboard, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: `test-hub-ci-retry-${crypto.randomUUID()}`,
        }),
    });
    expect(calls).toBe(2);
  }, 60_000);

  test("runOpsCiDashboardTimings retries a transient refresh failure once", async () => {
    const environment = getEnvironment();
    let calls = 0;
    await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.OPS,
      workflowPath,
      activities: {
        refreshCiDashboardTimings: () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("Hub restarting (503)");
          }
        },
      },
      execute: () =>
        environment.client.workflow.execute(runOpsCiDashboardTimings, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: `test-hub-ci-timings-retry-${crypto.randomUUID()}`,
        }),
    });
    expect(calls).toBe(2);
  }, 60_000);
});
