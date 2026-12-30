import { TypedSearchAttributes } from "@temporalio/common";
import { describe, expect, test, vi } from "vitest";
import { ciPipelineFinding } from "./homelab-audit-ci.ts";
import {
  interpretArgoApplications,
  prometheusCount,
  PrometheusResultSchema,
} from "./homelab-audit-collectors.ts";
import { trimAuditFindings } from "./audit/alerts.ts";
import { collectTemporalNamespaceWithDeps } from "./audit/temporal-health.ts";
import { temporalHealthQueries } from "./audit/temporal-queries.ts";
import { interpretKubernetesWorkloads } from "./homelab-audit-kubernetes.ts";
import { buildHomelabAuditReport } from "#shared/reports/homelab-audit-report.ts";
import {
  TEMPORAL_SCHEDULED_BY_ID,
  type ScheduleHealthReader,
} from "#activities/ops/temporal-schedules-client.ts";

describe("homelab audit collector interpretation", () => {
  test("does not mistake a healthy manual Argo application for broken automation", () => {
    const result = interpretArgoApplications([
      {
        metadata: { name: "manual-app" },
        spec: {},
        status: {
          sync: { status: "OutOfSync" },
          health: { status: "Healthy" },
        },
      },
    ]);

    expect(result.summary).toBe("0 unhealthy of 1 apps");
    expect(result.findings).toEqual([]);
  });

  test("interprets an explicit Argo automation disable semantically", () => {
    const result = interpretArgoApplications([
      {
        metadata: { name: "disabled-automation" },
        spec: { syncPolicy: { automated: { enabled: false, prune: true } } },
        status: {
          sync: { status: "OutOfSync" },
          health: { status: "Degraded" },
        },
      },
    ]);

    expect(result.findings[0]?.detail).toContain("automation=disabled");
    expect(result.findings[0]?.detail).not.toContain("automation=enabled");
    expect(result.findings[0]).toMatchObject({
      id: "argocd/application/disabled-automation",
      condition: "sync=OutOfSync;health=Degraded;operationFailed=false",
    });
  });

  test("does not report healthy drift when automation is explicitly disabled", () => {
    const result = interpretArgoApplications([
      {
        metadata: { name: "disabled-manual-app" },
        spec: { syncPolicy: { automated: { enabled: false } } },
        status: {
          sync: { status: "OutOfSync" },
          health: { status: "Healthy" },
        },
      },
    ]);

    expect(result.summary).toBe("0 unhealthy of 1 apps");
    expect(result.findings).toEqual([]);
  });

  test("treats a legacy automated block without enabled as enabled", () => {
    const result = interpretArgoApplications([
      {
        metadata: { name: "legacy-automation" },
        spec: {
          syncPolicy: { automated: { prune: true, selfHeal: true } },
        },
        status: {
          sync: { status: "OutOfSync" },
          health: { status: "Healthy" },
        },
      },
    ]);

    expect(result.findings[0]?.detail).toContain(
      "automation=enabled (prune=true, selfHeal=true, allowEmpty=false)",
    );
  });

  test("reports failed step log evidence instead of inferring from its label", () => {
    const finding = ciPipelineFinding(
      {
        number: 9001,
        status: "failure",
        commit: "abc123",
        created: 1_784_505_600,
        workflows: [
          {
            name: "verify",
            state: "failure",
            children: [{ id: 1, name: "Typecheck", state: "failure" }],
          },
        ],
      },
      [
        "pipeline #9001 verify/Typecheck: kubernetes scheduler rejected pod: Insufficient memory",
      ],
    );

    expect(finding.summary).toContain("#9001 failure");
    expect(finding).toMatchObject({
      id: "ci-main/pipeline/9001",
      condition: "failure",
    });
    expect(finding.detail).toContain("Insufficient memory");
  });

  test("finds recently closed Temporal failures regardless of start time", () => {
    const queries = temporalHealthQueries(new Date("2026-08-10T18:00:00.000Z"));

    expect(queries.failed).toBe(
      'ExecutionStatus IN ("Failed", "TimedOut") AND CloseTime > "2026-08-09T18:00:00.000Z"',
    );
    expect(queries.failed).not.toContain("StartTime");
    expect(queries.stalled).toContain('StartTime < "2026-08-10T12:00:00.000Z"');
  });

  test("does not report completed job pods as unhealthy because containers exited", () => {
    const result = interpretKubernetesWorkloads({
      items: [
        {
          kind: "Pod",
          metadata: { name: "completed-job", namespace: "maintenance" },
          status: {
            phase: "Succeeded",
            containerStatuses: [{ name: "job", ready: false, restartCount: 0 }],
          },
        },
      ],
    });

    expect(result.summary).toBe("0 unhealthy of 1 workloads");
    expect(result.findings).toEqual([]);
  });

  test("reports a Deployment with missing replicas even when no pod is listed", () => {
    const result = interpretKubernetesWorkloads({
      items: [
        {
          kind: "Deployment",
          metadata: { name: "api", namespace: "service" },
          spec: { replicas: 2 },
          status: { availableReplicas: 0, updatedReplicas: 0 },
        },
      ],
    });

    expect(result.summary).toBe("1 unhealthy of 1 workloads");
    expect(result.findings[0]?.summary).toContain("Deployment");
    expect(result.findings[0]?.detail).toContain("desired=2; available=0");
  });

  test("refuses a clean verdict when any required collector failed", () => {
    const report = buildHomelabAuditReport(
      {
        startedAt: "2026-08-10T16:00:00.000Z",
        completedAt: "2026-08-10T16:01:00.000Z",
        checks: [
          {
            id: "collector",
            label: "Collector",
            required: true,
            status: "failed",
            summary: "API unavailable",
            evidenceReceiptIds: ["collector-evidence"],
          },
        ],
        evidence: [
          {
            id: "collector-evidence",
            source: "collector API",
            observedAt: "2026-08-10T16:00:30.000Z",
            status: "failure",
            excerpt: "HTTP 503",
          },
        ],
        findings: [],
        limitations: ["Collector did not complete: HTTP 503"],
      },
      undefined,
    );

    expect(report).toMatchObject({
      execution: "partial",
      verdict: "inconclusive",
    });
  });

  test("caps unbounded audit findings while preserving higher severities and truncating oversized details", () => {
    const noisyFindings = [
      ...Array.from({ length: 250 }, (_, index) => ({
        id: `info-${String(index)}`,
        severity: "info" as const,
        summary: `Info ${String(index)}`,
        detail: "x".repeat(2000),
        evidenceReceiptIds: ["e"],
      })),
      {
        id: "crit-1",
        severity: "critical" as const,
        summary: "Critical finding",
        detail: "y".repeat(2000),
        evidenceReceiptIds: ["e"],
      },
    ];
    const trimmed = trimAuditFindings(noisyFindings, 50);
    expect(trimmed).toHaveLength(50);
    expect(trimmed[0]?.id).toBe("crit-1");
    expect(trimmed[0]?.detail?.length).toBeLessThanOrEqual(1000);
    expect(trimmed.at(-1)?.id).toBe("homelab-audit/findings-trimmed");
    expect(trimmed.at(-1)?.summary).toContain("202 additional audit findings");
  });
});

describe("GCX Prometheus evidence", () => {
  test("parses and counts instant-vector results", () => {
    const result = PrometheusResultSchema.parse({
      status: "success",
      data: {
        resultType: "vector",
        result: [
          { metric: { alertname: "One" }, value: [1, "1"] },
          { metric: { alertname: "Two" }, value: [1, "1"] },
        ],
      },
    });
    expect(prometheusCount(result)).toBe(2);
  });

  test("rejects a failed Prometheus response", () => {
    expect(() =>
      PrometheusResultSchema.parse({
        status: "error",
        data: { resultType: "vector", result: [] },
      }),
    ).toThrow();
  });
});

function createScheduleReader(
  scheduleIds: readonly string[],
  listCompletedActions: ScheduleHealthReader["listCompletedActions"],
): {
  reader: ScheduleHealthReader;
  readScopes: number[];
} {
  const readScopes: number[] = [];
  const reader: ScheduleHealthReader = {
    withReadScope: (scope, operation) => {
      readScopes.push(scope.deadline);
      return operation();
    },
    list: async function* () {
      for (const scheduleId of scheduleIds) {
        yield { scheduleId };
      }
    },
    describeSchedule: (scheduleId) =>
      Promise.resolve({
        action: {
          type: "startWorkflow",
          workflowType: "scheduledWork",
          taskQueue: "infra",
          workflowId: `${scheduleId}-wf`,
        },
        state: { paused: false },
        info: {
          // Recent ring only contains newer actions (older failed action aged out).
          recentActions: [
            {
              scheduledAt: new Date("2026-10-09T11:00:00.000Z"),
              takenAt: new Date("2026-10-09T11:00:00.000Z"),
              action: {
                type: "startWorkflow" as const,
                workflow: {
                  workflowId: `${scheduleId}-recent`,
                  firstExecutionRunId: `${scheduleId}-recent-run`,
                },
              },
            },
          ],
          nextActionTimes: [new Date("2026-10-09T13:00:00.000Z")],
          numActionsTaken: 50,
          numActionsMissedCatchupWindow: 0,
          numActionsSkippedOverlap: 0,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          lastUpdatedAt: undefined,
          runningActions: [],
        },
      }),
    describeExecution: () => Promise.resolve({ status: "COMPLETED" }),
    listCompletedActions,
  };
  return { reader, readScopes };
}

describe("bounded Temporal namespace health collection", () => {
  const now = new Date("2026-10-09T12:00:00.000Z");
  const queries = temporalHealthQueries(now);

  test("recovers failures outside recentActions via bounded per-schedule queries without any unbounded scan", async () => {
    const listCompletedActions = vi.fn<
      ScheduleHealthReader["listCompletedActions"]
    >((_since, firstForSchedule) => {
      if (firstForSchedule === "flaky-schedule") {
        return Promise.resolve([
          {
            scheduleId: "flaky-schedule",
            workflowId: "flaky-schedule-completed-0200",
            scheduledAt: "2026-10-09T02:00:00.000Z",
            closedAt: "2026-10-09T02:01:00.000Z",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const { reader, readScopes } = createScheduleReader(
      ["healthy-1", "healthy-2", "flaky-schedule"],
      listCompletedActions,
    );

    const failedWorkflows = [
      {
        workflowId: "flaky-schedule-failed-0100",
        runId: "run-0100",
        type: "scheduledWork",
        startTime: new Date("2026-10-09T01:00:00.000Z"),
        typedSearchAttributes: new TypedSearchAttributes([
          { key: TEMPORAL_SCHEDULED_BY_ID, value: "flaky-schedule" },
        ]),
        raw: { firstRunId: "run-0100" },
      },
      {
        workflowId: "flaky-schedule-failed-0300",
        runId: "run-0300",
        type: "scheduledWork",
        startTime: new Date("2026-10-09T03:00:00.000Z"),
        typedSearchAttributes: new TypedSearchAttributes([
          { key: TEMPORAL_SCHEDULED_BY_ID, value: "flaky-schedule" },
        ]),
        raw: { firstRunId: "run-0300" },
      },
      {
        workflowId: "unscheduled-failed",
        runId: "run-unscheduled",
        type: "adHocWork",
        startTime: new Date("2026-10-09T04:00:00.000Z"),
        typedSearchAttributes: new TypedSearchAttributes(),
        raw: { firstRunId: "run-unscheduled" },
      },
    ];

    const result = await collectTemporalNamespaceWithDeps("prod", queries, {
      reader,
      now,
      listWorkflows: async function* (query) {
        if (query === queries.failed) {
          for (const workflow of failedWorkflows) {
            yield workflow;
          }
        }
      },
      describeWorkflow: (workflowId) =>
        Promise.resolve({
          runId: `latest-${workflowId}`,
          status: { name: "FAILED" as const },
          raw: {},
        }),
    });

    // Zero unbounded scans (`firstForSchedule === undefined`) and healthy schedules skipped.
    expect(listCompletedActions).toHaveBeenCalledTimes(1);
    expect(listCompletedActions).toHaveBeenCalledWith(
      new Date("2026-10-09T01:00:00.000Z"),
      "flaky-schedule",
    );
    expect(
      listCompletedActions.mock.calls.every(
        ([, firstForSchedule]) => firstForSchedule !== undefined,
      ),
    ).toBe(true);
    // Both inspectScheduleHealth and the bounded completion lookup run inside read scopes.
    expect(readScopes).toHaveLength(2);

    const byId = new Map(
      result.failed.map((workflow) => [workflow.workflowId, workflow]),
    );
    expect(byId.get("flaky-schedule-failed-0100")?.recoveredBy).toBe(
      "schedule flaky-schedule completed a later action flaky-schedule-completed-0200",
    );
    expect(byId.get("flaky-schedule-failed-0300")?.recoveredBy).toBeUndefined();
    expect(byId.get("unscheduled-failed")?.recoveredBy).toBeUndefined();
    expect(result.scheduleCount).toBe(3);
  });

  test("issues zero completion queries when there are no failed scheduled workflows", async () => {
    const listCompletedActions = vi.fn<
      ScheduleHealthReader["listCompletedActions"]
    >(() => Promise.resolve([]));
    const { reader, readScopes } = createScheduleReader(
      ["healthy-1", "healthy-2", "healthy-3"],
      listCompletedActions,
    );

    const result = await collectTemporalNamespaceWithDeps("prod", queries, {
      reader,
      now,
      listWorkflows: async function* () {
        // No failed or stalled workflows.
      },
      describeWorkflow: () =>
        Promise.resolve({
          runId: "unused",
          status: { name: "COMPLETED" as const },
          raw: {},
        }),
    });

    expect(listCompletedActions).not.toHaveBeenCalled();
    expect(readScopes).toHaveLength(1);
    expect(result.failed).toEqual([]);
    expect(result.scheduleCount).toBe(3);
  });
});
