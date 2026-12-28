import { describe, test, expect, it } from "vitest";
import type { Duration } from "@temporalio/common";
import {
  ScheduleOverlapPolicy,
  type ScheduleUpdateOptions,
} from "@temporalio/client";
import { LanePriorWorkflowInputSchema } from "#activities/lane-prior-refresh.ts";
import { ChampionMetaWorkflowInputSchema } from "#activities/scout/champion-meta-refresh.ts";
import { DYNAMIC_AGENT_TASK_MEMO_KEY } from "#shared/agent/agent-task-identifiers.ts";
import {
  DELETED_SCHEDULE_IDS,
  DELETED_SCHEDULES,
  buildSchedulePolicies,
  routeDynamicAgentTaskSchedule,
  terminateRetiredWorkflowExecutions,
} from "./register-schedules.ts";
import { SCHEDULES } from "./schedule-definitions.ts";
import {
  isOrphanSchedule,
  isOwnedScoutReportSchedule,
  isReconcilableDynamicAgentTaskSchedule,
} from "./reconciliation/orphan-detection.ts";
import { buildScheduleState } from "./schedule-state.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  buildExecutionStartMetadata,
  type TemporalBootstrapMetadata,
} from "#shared/execution-metadata.ts";
import * as workflowEntrypoint from "#workflows/index.ts";
import { scoutPostMatchDiscoveryInputCodec } from "@scout-for-lol/temporal/workflow-contracts";

const DYNAMIC_AGENT_TASK_MEMO = {
  [DYNAMIC_AGENT_TASK_MEMO_KEY]: true,
} as const;

const TEST_BOOTSTRAP: TemporalBootstrapMetadata = {
  environment: "dev",
  releaseCommit: "0123456789abcdef0123456789abcdef01234567",
};

const OWNED_SCOUT_REPORT_MEMO = {
  owner: "scout-for-lol",
  stage: "beta",
  reportId: "report_123",
  schemaVersion: 1,
} as const;

test("Scout report schedules require an exact id and ownership memo match", () => {
  expect(
    isOwnedScoutReportSchedule(
      "scout-beta-report-report_123",
      OWNED_SCOUT_REPORT_MEMO,
      "beta",
    ),
  ).toBe(true);
  expect(
    isOwnedScoutReportSchedule(
      "scout-prod-report-report_123",
      OWNED_SCOUT_REPORT_MEMO,
      "beta",
    ),
  ).toBe(false);
  expect(
    isOwnedScoutReportSchedule(
      "scout-beta-report-report_123",
      OWNED_SCOUT_REPORT_MEMO,
      "prod",
    ),
  ).toBe(false);
  expect(
    isOwnedScoutReportSchedule(
      "scout-beta-report-report_123",
      {
        ...OWNED_SCOUT_REPORT_MEMO,
        owner: "unknown",
      },
      "beta",
    ),
  ).toBe(false);
});

function findScheduleById(id: string) {
  const schedule = SCHEDULES.find((candidate) => candidate.id === id);
  if (schedule === undefined) {
    throw new Error(`Missing schedule ${id}`);
  }
  return schedule;
}

test("weekly Storm drafting retires its bootstrap pause and preserves operator holds", () => {
  const schedule = findScheduleById("the-storm-weekly-news");
  expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
  expect(
    buildScheduleState(
      schedule,
      {},
      {
        paused: true,
        note: "Awaiting production Storm news scan and approval acceptance",
      },
    ),
  ).toEqual({ paused: false });
  const operatorHold = { paused: true, note: "Paused by operator" };
  expect(buildScheduleState(schedule, {}, operatorHold)).toEqual(operatorHold);
});

test("Reddit outreach is registered on a five-minute interval and starts paused", () => {
  const schedule = findScheduleById("the-storm-reddit-outreach");
  expect(schedule).toMatchObject({
    workflowType: "runStormRedditOutreach",
    timing: { kind: "interval", every: 5 * 60_000 },
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 minute",
    workflowExecutionTimeout: "15 minutes",
  });
  expect(buildScheduleState(schedule, {})).toEqual({
    paused: true,
    note: schedule.initialPauseNote,
  });
});

test("every declared schedule workflow is exported by the workflow bundle", () => {
  const exportedWorkflowTypes = new Set(Object.keys(workflowEntrypoint));
  const missingWorkflowTypes = [
    ...new Set(
      SCHEDULES.filter(
        (schedule) => schedule.taskQueue === TASK_QUEUES.WORKFLOWS,
      ).map((schedule) => schedule.workflowType),
    ),
  ].filter((workflowType) => !exportedWorkflowTypes.has(workflowType));

  expect(missingWorkflowTypes).toEqual([]);
});

test.each(["beta", "prod"] as const)(
  "the %s post-match schedule keeps its ID while routing through V2 dispatch",
  (stage) => {
    const schedule = findScheduleById(`scout-${stage}-postmatch-discovery`);
    expect(schedule.workflowType).toBe("scoutPostMatchDiscoveryWorkflow");
    expect(schedule.args).toEqual([
      scoutPostMatchDiscoveryInputCodec.serialize({
        stage,
        trigger: "schedule",
      }),
    ]);
    expect(schedule.taskQueue).toBe(
      stage === "beta" ? TASK_QUEUES.SCOUT_BETA : TASK_QUEUES.SCOUT_PROD,
    );
  },
);

describe("central Workflow schedule routing", () => {
  const definitions = [
    ["ci-bun-cache-gc", "runBunCacheGcWorkflow", "1 hour"],
    ["kometa-daily", "runKometaWorkflow", "2 hours"],
    ["ci-uv-cache-prune-weekly", "runUvCachePruneWorkflow", "2 hours"],
    ["ci-trivy-db-refresh", "runTrivyDbRefreshWorkflow", "2 hours"],
    ["turbo-cache-clean-daily", "runTurboCacheCleanWorkflow", "30 minutes"],
    ["ci-workspace-reaper", "runCiWorkspaceReaperWorkflow", "1 hour"],
  ] as const;

  it.each(definitions)(
    "%s keeps its workflow identity on the deterministic Workflow queue",
    (id, workflowType, workflowExecutionTimeout) => {
      const schedule = findScheduleById(id);
      expect(schedule.workflowType).toBe(workflowType);
      expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
      expect(schedule.requiredEnvironment).toBeUndefined();
      expect(schedule.workflowExecutionTimeout).toBe(workflowExecutionTimeout);
    },
  );
});

describe("central schedule routing", () => {
  test("Delivery bootstrap installs an explicitly paused dedicated dispatch Schedule", () => {
    const schedule = findScheduleById("delivery-dispatch");
    expect(schedule).toMatchObject({
      namespace: "prod",
      workflowType: "deliveryDispatchWorkflow",
      timing: { kind: "interval", every: "1 minute" },
      taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "3 minutes",
      catchupWindow: "5 minutes",
    });
    expect(buildScheduleState(schedule, {}, undefined, false)).toEqual({
      paused: true,
      note: "Awaiting Delivery service activation, executor credentials and compatible Workflow workers",
    });
  });

  test("Delivery housekeeping runs on its own dedicated Schedule isolated from dispatch", () => {
    const schedule = findScheduleById("delivery-housekeeping");
    expect(schedule).toMatchObject({
      namespace: "prod",
      workflowType: "deliveryHousekeepingWorkflow",
      args: [],
      timing: { kind: "interval", every: "1 minute" },
      taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "5 minutes",
      catchupWindow: "5 minutes",
    });
    expect(schedule.memo.length).toBeGreaterThan(0);
    expect(buildScheduleState(schedule, {}, undefined, false)).toEqual({
      paused: false,
    });
  });
  it.each([
    "vacuum-9am",
    "vacuum-12pm",
    "vacuum-5pm",
    "good-morning-weekday-preheat",
    "good-morning-weekday-wake",
    "good-morning-weekday-up",
    "good-morning-weekend-preheat",
    "good-morning-weekend-wake",
    "good-morning-weekend-up",
  ])("routes %s to the shared Workflow queue", (id) => {
    expect(findScheduleById(id).taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
  });

  it.each(["report-freshness-monitor", "temporal-failure-watch"])(
    "routes %s to the shared Workflow queue",
    (id) => {
      expect(findScheduleById(id).taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
    },
  );

  test("routes every central schedule to the shared Workflow queue", () => {
    const centralSchedules = SCHEDULES.filter(
      (schedule) =>
        schedule.taskQueue !== TASK_QUEUES.SCOUT_BETA &&
        schedule.taskQueue !== TASK_QUEUES.DELIVERY_WORKFLOWS &&
        schedule.taskQueue !== TASK_QUEUES.SCOUT_PROD,
    );
    expect(
      new Set(centralSchedules.map((schedule) => schedule.taskQueue)),
    ).toEqual(new Set([TASK_QUEUES.WORKFLOWS]));
  });
});

test("dynamic agent schedules preserve state while moving future runs", () => {
  const existing: ScheduleUpdateOptions = {
    spec: {
      cronExpressions: ["0 9 * * *"],
      timezone: "America/Los_Angeles",
    },
    action: {
      type: "startWorkflow",
      workflowType: "agentTaskWorkflow",
      taskQueue: TASK_QUEUES.AGENT_TASK,
      args: [{ title: "Inspect production" }],
    },
    policies: { overlap: ScheduleOverlapPolicy.SKIP },
    state: { paused: true, note: "operator pause" },
  };

  const executionMetadata = buildExecutionStartMetadata({
    bootstrap: TEST_BOOTSTRAP,
    workflowType: "agentTaskWorkflow",
    taskQueue: TASK_QUEUES.WORKFLOWS,
    trigger: "schedule",
    summary: "Run agentTaskWorkflow",
    description: "Recurring agent task scheduled via the agent-task API.",
  });

  expect(routeDynamicAgentTaskSchedule(existing, TEST_BOOTSTRAP)).toEqual({
    ...existing,
    action: {
      ...existing.action,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      ...executionMetadata,
    },
  });
});

test("dynamic schedule reconciliation rejects a forged ownership marker", () => {
  const unrelated: ScheduleUpdateOptions = {
    spec: { intervals: [{ every: "1 hour" }] },
    action: {
      type: "startWorkflow",
      workflowType: "runDnsAudit",
      taskQueue: TASK_QUEUES.INFRA,
      args: [],
    },
    state: {},
  };

  expect(() =>
    routeDynamicAgentTaskSchedule(unrelated, TEST_BOOTSTRAP),
  ).toThrow("must start agentTaskWorkflow");
});

describe("declared schedules are never reconciled as dynamic agent tasks", () => {
  const declaredIds = new Set(SCHEDULES.map((schedule) => schedule.id));

  test("an undeclared schedule carrying the marker is still reconciled", () => {
    expect(
      isReconcilableDynamicAgentTaskSchedule(
        "agent-task-adhoc-1",
        DYNAMIC_AGENT_TASK_MEMO,
        declaredIds,
      ),
    ).toBe(true);
    expect(
      isReconcilableDynamicAgentTaskSchedule(
        "some-agent-created-id",
        DYNAMIC_AGENT_TASK_MEMO,
        declaredIds,
      ),
    ).toBe(true);
  });

  // Regression: ci-io-post-merge-impact (retired 2026-09) was created as a
  // dynamic agent task and later promoted into SCHEDULES. Temporal memos are
  // immutable after creation, so its live memo still carried the marker while
  // its action started runCiIoImpact. Reconciling it threw "must start
  // agentTaskWorkflow" and crash-looped the worker before it could register
  // any schedule. The behavior pin now uses dns-audit-daily since the
  // original schedule is deleted.
  test("a declared schedule with a stale marker is skipped", () => {
    expect(declaredIds.has("dns-audit-daily")).toBe(true);
    expect(
      isReconcilableDynamicAgentTaskSchedule(
        "dns-audit-daily",
        {
          ...DYNAMIC_AGENT_TASK_MEMO,
          description: "Agent task: stale marker on a declared schedule",
        },
        declaredIds,
      ),
    ).toBe(false);
  });

  test("every declared schedule is skipped even if it looks dynamic", () => {
    for (const schedule of SCHEDULES) {
      expect(
        isReconcilableDynamicAgentTaskSchedule(
          schedule.id,
          DYNAMIC_AGENT_TASK_MEMO,
          declaredIds,
        ),
      ).toBe(false);
    }
  });

  // The precedence must match isOrphanSchedule's, which already resolves
  // declared-vs-dynamic the same way.
  test("declared precedence matches orphan detection", () => {
    expect(
      isOrphanSchedule({
        scheduleId: "dns-audit-daily",
        memo: DYNAMIC_AGENT_TASK_MEMO,
        namespace: "prod",
        declaredIds,
        deletedIds: new Set(DELETED_SCHEDULE_IDS),
      }),
    ).toBe(false);
  });
});

test("dependency summary timeout covers every retried report phase", () => {
  expect(findScheduleById("deps-summary-weekly").workflowExecutionTimeout).toBe(
    "3 hours",
  );
});

test("Analytics schedules run daily in UTC on the shared Workflow queue", () => {
  expect(findScheduleById("analytics-maintenance")).toMatchObject({
    workflowType: "runAnalyticsMaintenanceWorkflow",
    args: [],
    timing: { kind: "cron", expression: "30 8 * * *", timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "20 minutes",
  });
  expect(findScheduleById("analytics-pinterest-sync")).toMatchObject({
    workflowType: "runAnalyticsPinterestSyncWorkflow",
    args: [],
    timing: { kind: "cron", expression: "0 9 * * *", timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "40 minutes",
  });
  expect(
    findScheduleById("analytics-storm-discord-invites-sync"),
  ).toMatchObject({
    workflowType: "runStormDiscordInvitesSyncWorkflow",
    args: [],
    timing: { kind: "cron", expression: "15 * * * *", timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "15 minutes",
  });
});

test("Feeds refresh runs every 30 minutes on the shared Workflow queue", () => {
  const schedule = findScheduleById("feeds-refresh");
  expect(schedule.workflowType).toBe("runFeedsRefreshWorkflow");
  expect(schedule.timing).toEqual({
    kind: "cron",
    expression: "13,43 * * * *",
    timezone: "America/Los_Angeles",
  });
  expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
  expect(schedule.catchupWindow).toBe("5 minutes");
  expect(schedule.workflowExecutionTimeout).toBe("5 minutes");
});

test("Flags inventory sync starts on the shared Workflow queue", () => {
  expect(findScheduleById("flag-inventory-sync")).toMatchObject({
    workflowType: "runFlagInventorySync",
    args: [],
    timing: {
      kind: "cron",
      expression: "*/2 * * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "15 minutes",
  });
});

test("Merge requires explicit cutover and preserves the pause across worker rollouts", () => {
  const schedule = findScheduleById("merge-tick");
  expect(schedule).toMatchObject({
    workflowType: "runMergeTick",
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    timing: { kind: "interval", every: "30 seconds" },
    catchupWindow: "1 minute",
  });
  const initial = buildScheduleState(schedule, {});
  expect(initial).toEqual({
    paused: true,
    note: expect.stringContaining("explicit cutover"),
  });
  expect(buildScheduleState(schedule, {}, initial)).toEqual(initial);
  expect(buildScheduleState(schedule, {}, { paused: false })).toEqual({
    paused: false,
  });
});

test("billed LLM cost reconciles hourly on the shared Workflow queue", () => {
  expect(findScheduleById("llm-billed-cost-hourly")).toMatchObject({
    workflowType: "runLlmBilledCostReconciliation",
    args: [],
    timing: { kind: "cron", expression: "17 * * * *", timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
  });
});

test("external account monitoring polls every 6 hours on the shared Workflow queue and lifts its rollout pause", () => {
  const schedule = findScheduleById("external-account-monitoring");
  expect(schedule).toMatchObject({
    workflowType: "runExternalAccountMonitoring",
    args: [],
    timing: { kind: "cron", expression: "23 */6 * * *", timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
  });
  expect(schedule.initialPauseNote).toBeUndefined();
  expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
  expect(
    buildScheduleState(
      schedule,
      {},
      {
        paused: true,
        note: "Awaiting 100% candidate traffic for runExternalAccountMonitoring; stable workers do not register this Workflow",
      },
    ),
  ).toEqual({ paused: false });
  expect(
    buildScheduleState(schedule, {}, { paused: true, note: "operator hold" }),
  ).toEqual({ paused: true, note: "operator hold" });
});

test.each([
  "ci-maintenance-dispatch",
  "the-storm-rwf-recording-archive",
  "artifacts-cleanup",
  "container-fault-watch",
  "hub-retention-purge",
  "storm-staff-retention",
  "starlight-karma-recap",
  "delivery-artifact-retention",
])("%s starts paused until its new Workflow is deployed", (scheduleId) => {
  const schedule = findScheduleById(scheduleId);
  expect(schedule.initialPauseNote).toContain("100% candidate traffic");
  expect(buildScheduleState(schedule, {})).toEqual({
    paused: true,
    note: schedule.initialPauseNote,
  });
  expect(
    buildScheduleState(
      schedule,
      {},
      { paused: false, note: "Canary accepted" },
    ),
  ).toEqual({
    paused: false,
  });
});

test("billed LLM cost remains paused until the candidate receives all Workflow traffic", () => {
  // Stable workers do not register this Workflow, so its schedule must remain
  // paused until the candidate receives 100% of traffic.
  const initialPauseNote = findScheduleById(
    "llm-billed-cost-hourly",
  )?.initialPauseNote;
  expect(initialPauseNote).toContain("100% candidate traffic");
  expect(initialPauseNote).toContain(
    "stable workers do not register this Workflow",
  );
  const schedule = findScheduleById("llm-billed-cost-hourly");
  expect(
    buildScheduleState(
      schedule,
      {},
      {
        paused: true,
        note: "Awaiting Workflow candidate promotion with runLlmBilledCostReconciliation",
      },
    ),
  ).toEqual({ paused: true, note: initialPauseNote });
  expect(
    buildScheduleState(
      schedule,
      {},
      {
        paused: true,
        note: "Paused by operator for incident review",
      },
    ),
  ).toEqual({ paused: true, note: "Paused by operator for incident review" });
});

describe("ops overview schedules", () => {
  test.each([
    ["ops-ci-dashboard", "runOpsCiDashboard", "1 minute"],
    ["ops-ci-dashboard-timings", "runOpsCiDashboardTimings", "15 minutes"],
  ] as const)(
    "%s has an independent cadence and skips overlaps",
    (id, workflowType, every) => {
      expect(findScheduleById(id)).toMatchObject({
        workflowType,
        args: [],
        timing: { kind: "interval", every },
        taskQueue: TASK_QUEUES.WORKFLOWS,
        overlap: ScheduleOverlapPolicy.SKIP,
      });
    },
  );

  test("the snapshot runs every five minutes, skipping overlaps and stale catchup", () => {
    expect(findScheduleById("ops-snapshot")).toMatchObject({
      workflowType: "runOpsSnapshot",
      args: [],
      timing: {
        kind: "cron",
        expression: "*/5 * * * *",
        timezone: "America/Los_Angeles",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      catchupWindow: "5 minutes",
      workflowExecutionTimeout: "5 minutes",
    });
    expect(
      buildSchedulePolicies(findScheduleById("ops-snapshot")).catchupWindow,
    ).toBe("5 minutes");
  });

  test.each([
    ["ops-digest-daily", "daily", "30 6 * * *"],
    ["ops-digest-weekly", "weekly", "0 7 * * 1"],
  ] as const)("%s triggers the %s digest at %s Pacific", (id, kind, cron) => {
    expect(findScheduleById(id)).toMatchObject({
      workflowType: "runOpsDigest",
      args: [{ kind }],
      timing: {
        kind: "cron",
        expression: cron,
        timezone: "America/Los_Angeles",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "10 minutes",
    });
  });

  test("renovate-delta-enrichment runs every 30 minutes and starts paused until cutover", () => {
    const schedule = findScheduleById("renovate-delta-enrichment");
    expect(schedule).toMatchObject({
      workflowType: "runRenovateDeltaEnrichment",
      args: [],
      timing: {
        kind: "cron",
        expression: "12,42 * * * *",
        timezone: "America/Los_Angeles",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "15 minutes",
      initialPauseNote:
        "Awaiting 100% candidate traffic for runRenovateDeltaEnrichment; stable workers do not register this Workflow",
    });
    expect(buildScheduleState(schedule, {})).toEqual({
      paused: true,
      note: schedule.initialPauseNote,
    });
    expect(
      buildScheduleState(
        schedule,
        {},
        { paused: false, note: "Candidate promoted to 100%" },
      ),
    ).toEqual({
      paused: false,
    });
  });
});

test.each([
  ["scout-season-refresh-weekly", "90 minutes", 78],
  ["scout-queue-windows-daily", "90 minutes", 75],
] as const)(
  "%s timeout covers work retries and both report-delivery paths",
  (scheduleId, expectedTimeout, minimumBudgetMinutes) => {
    const timeout = findScheduleById(scheduleId).workflowExecutionTimeout;
    expect(timeout).toBe(expectedTimeout);
    if (timeout === undefined) throw new Error(`${scheduleId} lacks a timeout`);
    expect(durationToMs(timeout)).toBeGreaterThanOrEqual(
      minimumBudgetMinutes * ONE_MINUTE,
    );
  },
);

function configuredEnvironment(
  schedule: ReturnType<typeof findScheduleById>,
): Record<string, string> {
  return Object.fromEntries([
    ...(schedule.requiredEnvironment ?? []).map((name) => [name, "set"]),
    ...(schedule.requiredPresentEnvironment ?? []).map((name) => [name, ""]),
  ]);
}

// ---------------------------------------------------------------------------
// Maximum total sleep time per workflow type, in milliseconds.
//
// Update this map whenever a workflow's `await sleep(...)` durations change.
// The test below asserts each schedule's `workflowExecutionTimeout` exceeds
// this number plus a slack budget — preventing the regression where
// goodMorningEarly's 30m timeout was less than its 60m bathroom-heat sleep
// (incident: 2026-05-08).
//
// Every scheduled workflow must be listed either here or in
// WORKFLOWS_WITHOUT_LONG_SLEEPS below. New schedules should make that
// classification explicit so this test cannot silently skip them.
// ---------------------------------------------------------------------------
const ONE_MINUTE = 60 * 1000;
const ONE_HOUR = 60 * ONE_MINUTE;

const WORKFLOW_MAX_SLEEP_MS: Record<string, number> = {
  // New preheat runs sleep 8 × 15m (120 minutes) after floor-preheat-120m.
  // Replays recorded before that patch still sleep 13 × 15m (195 minutes).
  // The schedule timeout has to cover the longer path; 240 minutes still does.
  goodMorningPreheat: 195 * ONE_MINUTE,
  // wake-up: ~30 sec of media ramp + MORNING_HEAT_DURATION (60 minutes) heat hold
  goodMorningWakeUp: 60 * ONE_MINUTE,
  // get-up: ~5 sec sleep between volume ramps; <1m total
  goodMorningGetUp: ONE_MINUTE,
  // run-vacuum: verifyState delaySeconds=180 + 3 inter-attempt retry sleeps.
  // Activity time and retries are covered by SLACK_MS below.
  runVacuumIfNotHome: 7 * ONE_MINUTE,
  // nightly extended verify: up to 6 × 10m deferrals behind a CI canary, a 1m
  // read-back after an ambiguous write, then 2m polls until the pipeline ends
  // or the Workflow's 5h deadline (one poll may start just before it).
  runCiExtendedVerifyWorkflow: 6 * ONE_HOUR + 3 * ONE_MINUTE,
  scanStormWeeklyNews: 48 * ONE_HOUR,
};

// Escape hatch for a long-sleeping workflow that deliberately runs without a
// chain-wide execution timeout. Adding an exception requires an explicit rationale.
const WORKFLOWS_WITHOUT_EXECUTION_TIMEOUT = new Set<string>();

const WORKFLOWS_WITHOUT_LONG_SLEEPS = new Set([
  "runStormRedditOutreach",
  "dispatchStormPromotion",
  "reportStormPromotion",
  "publishStormWeeklyNews",
  "deliveryDispatchWorkflow",
  "deliveryHousekeepingWorkflow",
  "maintainStormForumWorkflow",
  "fetchSkillCappedManifest",
  "runFeedsRefreshWorkflow",
  "runOrangeRankSnapshotWorkflow",
  "runFlagInventorySync",
  "runLlmBilledCostReconciliation",
  // Fans out one bounded collector Activity per source in parallel, then one
  // publish Activity. No workflow-level sleeps; Activity timeouts and retry
  // budgets fit inside the five-minute execution timeout.
  "runOpsSnapshot",
  "runOpsCiDashboard",
  "runOpsCiDashboardTimings",
  "runCiBudgetAuditWorkflow",
  // Awaits a single triggerOpsDigest Activity; the dashboard renders and
  // sends. No workflow-level sleeps.
  "runOpsDigest",
  // Awaits a single bounded enrichRenovateVersionDeltas Activity on the ops
  // queue. No workflow-level sleeps.
  "runRenovateDeltaEnrichment",
  "runDailyRenovateRanking",
  "runRenovateBundleDispatch",
  "runAnthropicBatchReconciliation",
  // At most 100 sequential page Activities; no Workflow-level sleeps.
  "runLlmBudgetTotalsCheck",
  "runLlmPriceBackfill",
  // These workflows await one direct maintenance activity; the activity
  // timeout and retry policy are the relevant execution budget.
  "runBunCacheGcWorkflow",
  "runKometaWorkflow",
  "runUvCachePruneWorkflow",
  "runTrivyDbRefreshWorkflow",
  "runMainVulnScanWorkflow",
  "runLinkRotScanWorkflow",
  "runTurboCacheCleanWorkflow",
  // One bounded list-and-delete Activity on the infra queue.
  "runCiWorkspaceReaperWorkflow",
  "runTrackerAttachmentCleanup",
  // One bounded pod listing; no Workflow-level sleeps.
  "runContainerFaultWatch",
  "runHubRetentionPurge",
  "runStormStaffRetention",
  "runBrowserFreshnessCheck",
  "runMergeTick",
  "runStarlightKarmaRecap",
  // Chunked sweep Activities on the infra queue; no Workflow-level sleeps.
  "runSeaweedfsLifecycleEnforcer",
  // One listing Activity, then bounded delete batches on the infra queue; no
  // Workflow-level sleeps.
  "runDeliveryArtifactRetention",
  // On the ops queue: one bounded read Activity, then one single-attempt trigger Activity per
  // schedule due a rerun. No Workflow-level sleeps.
  "runScheduleReruns",
  // One bounded cleanup Activity per pass on the infra queue, at most ten
  // passes. No workflow-level sleeps.
  "runArtifactsCleanup",
  // Awaits one scan activity (clone + trivy fs) then report delivery and the
  // Alertmanager publish. No workflow-level sleeps; each activity carries its
  // own startToCloseTimeout + retry budget.
  "runMainVulnScanWorkflow",
  // Same shape as runMainVulnScanWorkflow: one lychee scan activity, then
  // report delivery and the Alertmanager publish. No workflow-level sleeps.
  "runLinkRotScanWorkflow",
  "monitorReportFreshness",
  "generateDependencySummary",
  "runDnsAudit",
  "runPqKeyExchangeProbe",
  "runSiteHealthAudit",
  "runWebInsightsMonitor",
  "runDdnsSyncWorkflow",
  // One bounded internal maintenance Activity on the infra queue.
  "runAnalyticsMaintenanceWorkflow",
  // One bounded Pinterest Ads v5 sync Activity on the infra queue.
  "runAnalyticsPinterestSyncWorkflow",
  // One bounded internal reconcile/maintenance Activity on the infra queue.
  "runAntispamReconcileWorkflow",
  "runAntispamDailyMaintenanceWorkflow",
  // One bounded Storm Discord invite snapshot Activity on the infra queue.
  "runStormDiscordInvitesSyncWorkflow",
  "runGitBackupWorkflow",
  "runHomelabAuditWorkflow",
  "agentTaskWorkflow",
  "runScoutDataDragonVersionCheck",
  "runScoutDataDragonWeeklyRefresh",
  "runScoutLanePriorsWeeklyRefresh",
  // Awaits a single refreshChampionMeta activity (clone + install + paced
  // meta API reads + PR on drift). No workflow-level sleeps.
  "runScoutChampionMetaRefresh",
  "runScoutTipRefresh",
  // Clones the monorepo, runs the deterministic catalog cross-check, opens a
  // PR on drift. No long sleeps of its own — the single refreshLlmCatalog
  // activity carries its own startToCloseTimeout + retry budget.
  "runLlmCatalogRefresh",
  // Awaits a single refreshHomelabCrdImports activity (clone + cdk8s imports
  // + PR on drift). No workflow-level sleeps; the activity carries its own
  // startToCloseTimeout + retry budget.
  "runHomelabCrdImportsRefresh",
  // Awaits a single refreshPokeemeraldData activity (clone + four raw
  // fetches + PR on drift). No workflow-level sleeps; the activity carries
  // its own startToCloseTimeout + retry budget.
  "runPokeemeraldDataRefresh",
  // Awaits a single refreshScoutShowcase activity (clone + scout install +
  // S3 downloads + PR on drift). No workflow-level sleeps; the activity
  // carries its own startToCloseTimeout + retry budget.
  "runScoutShowcaseRefresh",
  "runScoutQueueWindowsWatch",
  "runScoutSeasonRefreshWorkflow",
  "runZfsMaintenanceWorkflow",
  // Reset sleeps while polling the backup and Job only inside its heartbeat
  // Activity; the Workflow awaits that one bounded Activity.
  "runMiningWorldResetWorkflow",
  "runStormPlotReconciliationWorkflow",
  "runStormFountainReconciliationWorkflow",
  "runStormSeasonalWorldReconciliationWorkflow",
  "stormSeasonalCalendar",
  "runRwfRecordingArchiveWorkflow",
  // Awaits a single pruneScoutImages activity (list+delete). No workflow-level
  // sleeps; the activity carries its own startToCloseTimeout + retry budget.
  "runScoutImageGcWorkflow",
  "runVeleroOrphanAuditWorkflow",
  // Bounded inventory and log-retention Activities; no Workflow-level sleeps.
  "runWoodpeckerLogRetention",
  // One bounded signalWithStart Activity; durable coordination is separate.
  "runCiMaintenanceTick",
  "syncGolinks",
  "runDiscordArchiveDaily",
  "runGlitterContextRefresh",
  // Awaits a single pollWorkflowFailures activity (visibility list + per-
  // execution result() calls + one Alertmanager POST). No workflow-level
  // sleeps; the activity carries its own startToCloseTimeout + retry budget.
  "pollWorkflowFailuresWorkflow",
  // Scout's schedule entrypoints delegate immediately to queue-specific
  // activities or child workflows. Their activity retry budgets are bounded
  // independently; none sleeps inside Workflow code.
  "scoutPrematchDiscoveryWorkflow",
  "scoutPostMatchDiscoveryWorkflow",
  "scoutIngestionReconciliationWorkflow",
  "scoutParticipantCrawlWorkflow",
  // Repeats one bounded delete-batch Activity (at most 50 times per run) while
  // batches come back full; no Workflow-level sleeps.
  "scoutCrawlFrontierPruneWorkflow",
  // Repeats one bounded batch Activity (at most 20 times per run) while batches
  // come back full; no Workflow-level sleeps.
  "scoutRankRefreshWorkflow",
  "scoutPipelineReconciliationWorkflow",
  "scoutBackgroundJobWorkflow",
  "scoutReportScheduleReconcilerWorkflow",
  "scoutReportLakeWorkflow",
  // Awaits a single rehearseScheduleBotClone activity (clone + root install +
  // prettier + Data Dragon snapshot refresh in a scratch tree). No
  // workflow-level sleeps; the activity carries its own startToCloseTimeout
  // and heartbeat budget.
  "runScheduleRehearsalWorkflow",
  // One bounded report-delivery Activity; no Workflow-level sleeps.
  "runDailyNotificationCanary",
  // One bounded reconciliation Activity; no Workflow-level sleeps.
  "reconcileStreambotPlaybackWorkflow",
  // One bounded listing-refresh Activity; no Workflow-level sleeps.
  "refreshStreambotSportsListingsWorkflow",
  // Network mount observation followed by conditional Files sampling; neither
  // branch starts a child Workflow or waits on a Workflow timer.
  "observeMediaCapacityWorkflow",
  // One disk listing followed by one database pass; no Workflow-level sleeps.
  "scanMediaLibraryWorkflow",
  // One bounded handover pass; no Workflow-level sleeps.
  "handOverLegacyTitlesWorkflow",
  // Two bounded checks side by side; no Workflow-level sleeps.
  "checkMediaLinksWorkflow",
  // Two bounded Network Activities; neither starts a child or Workflow timer.
  "reconcileMediaPlaybackWorkflow",
  // One bounded guide-refresh Activity; no Workflow-level sleeps.
  "refreshMediaQualityGuidesWorkflow",
  "compareMediaPlexPresentationWorkflow",
  // Starts independent durable jobs without joining their polling or native
  // effects; page continuation and child-start acknowledgement add no timers.
  "maintainMediaSubtitlesV1Workflow",
  // One outbox-dispatch Activity; dispatched operations run independently.
  "dispatchMediaOutboxWorkflow",
  // At most 20 page Activities per run, then return or continue-as-new. No
  // Workflow timers; continue-as-new retains the chain execution timeout.
  "sweepMediaWorkflow",
  // Reads presence, weather, and two climate entities, then returns.
  // Weather and Home Assistant retries stay inside activity budgets.
  "applyClimateSchedule",
  // Awaits one bounded HA + Whisker LR5 poll Activity on temporal-home-worker;
  // no Workflow-level sleeps.
  "runLitterRobotMetricsPoll",
  // One bounded Delivery -> Agents reconciliation + stale sweep Activity; no Workflow-level sleeps.
  "runAgentDeliverySync",
  // One bounded Agents dispatch.tick Activity on the infra queue; no Workflow-level sleeps.
  "runAgentsDispatchTickWorkflow",
  // Single billing-queue Activity polling Anti-Captcha balance and AirVPN userinfo.
  "runExternalAccountMonitoring",
  // Single infra-queue Activity auditing App Store Connect certificates, profiles, and Bundle IDs.
  "runAppleAscAudit",
  // Single monarch-queue Activity fetching Monarch Money exports and persisting them to SeaweedFS S3.
  "runMonarchExportWorkflow",
  // One capture Activity, then one prune Activity; no Workflow-level sleeps.
  "runEtcdSnapshotWorkflow",
]);

const SLACK_MS = 5 * ONE_MINUTE;

// Tiny Temporal-Duration parser. Supports the string forms we use in the
// schedule registry (e.g. "5 minutes", "3 hours", "30 seconds"). Numeric
// inputs are interpreted as milliseconds (matches @temporalio/common).
function durationToMs(d: Duration): number {
  if (typeof d === "number") return d;
  const duration: string = d;
  const match = /^(\d+)\s*(second|minute|hour|day)s?$/.exec(duration.trim());
  if (match === null) {
    throw new Error(`Unrecognized Temporal duration string: "${duration}"`);
  }
  const n = Number(match[1]);
  const unit = match[2];
  const multiplier =
    unit === "second"
      ? 1000
      : unit === "minute"
        ? ONE_MINUTE
        : unit === "hour"
          ? ONE_HOUR
          : 24 * ONE_HOUR;
  return n * multiplier;
}

describe("schedule timeout vs workflow sleep", () => {
  test.each(SCHEDULES)(
    "$id timeout exceeds known sleeps + slack",
    (schedule) => {
      const maxSleep = WORKFLOW_MAX_SLEEP_MS[schedule.workflowType];
      if (maxSleep === undefined) {
        expect(WORKFLOWS_WITHOUT_LONG_SLEEPS).toContain(schedule.workflowType);
        return;
      }
      if (schedule.workflowExecutionTimeout === undefined) {
        if (WORKFLOWS_WITHOUT_EXECUTION_TIMEOUT.has(schedule.workflowType)) {
          return;
        }
        throw new Error(
          `${schedule.id}: workflowExecutionTimeout is unset but workflow ${schedule.workflowType} sleeps up to ${String(maxSleep)}ms`,
        );
      }
      const timeoutMs = durationToMs(schedule.workflowExecutionTimeout);
      const required = maxSleep + SLACK_MS;
      expect(timeoutMs).toBeGreaterThanOrEqual(required);
    },
  );
});

describe("durationToMs parser", () => {
  test("parses standard formats", () => {
    expect(durationToMs("5 minutes")).toBe(5 * ONE_MINUTE);
    expect(durationToMs("75 minutes")).toBe(75 * ONE_MINUTE);
    expect(durationToMs("3 hours")).toBe(3 * ONE_HOUR);
    expect(durationToMs("30 seconds")).toBe(30 * 1000);
    expect(durationToMs("1 minute")).toBe(ONE_MINUTE);
  });

  test("treats numbers as milliseconds", () => {
    expect(durationToMs(60_000)).toBe(60_000);
  });
});

describe("Scout champion-meta schedule config", () => {
  test("passes a valid meta API origin to its own workflow", () => {
    const schedule = findScheduleById("scout-champion-meta-weekly-refresh");
    expect(ChampionMetaWorkflowInputSchema.parse(schedule.args[0])).toEqual({
      metaOrigin: "https://scout-for-lol.com",
    });
  });
});

describe("Scout lane-prior schedule config", () => {
  test("passes explicit lane-prior eval inputs only to its own workflow", () => {
    const schedule = findScheduleById("scout-lane-priors-weekly-refresh");
    const input = LanePriorWorkflowInputSchema.parse(schedule.args[0]);
    expect(input.lanePriors).toMatchObject({
      bucket: "scout-prod",
      queueIds: [400, 420, 440, 480, 490],
      trainingStartDate: "2026-05-06",
      trainingEndDate: "2026-05-13",
      holdoutStartDate: "2026-05-14",
      holdoutEndDate: "2026-05-16",
      holdoutSampleSize: 100,
      holdoutSeed: "scout-lane-priors-patch-cadence-v1",
      threshold: 0.95,
    });
    expect(findScheduleById("scout-data-dragon-version-check").args).toEqual(
      [],
    );
    expect(findScheduleById("scout-data-dragon-weekly-refresh").args).toEqual(
      [],
    );
  });
});

describe("DELETED_SCHEDULE_IDS", () => {
  test("none of the deleted ids appear in active SCHEDULES", () => {
    const activeIds = SCHEDULES.map((s) => s.id);
    for (const deletedId of DELETED_SCHEDULE_IDS) {
      expect(activeIds).not.toContain(deletedId);
    }
  });
});

const RETIRED_FIXTURE = [
  { workflowType: "retiredProdWorkflow", namespace: "prod" },
  { workflowType: "retiredBetaWorkflow", namespace: "beta" },
] as const;

function createWorkflowQueryRecorder(queries: string[]) {
  return {
    workflow: {
      list({ query }: { query: string }) {
        queries.push(query);
        return (async function* () {
          // These tests assert which workflow types are queried.
        })();
      },
      getHandle() {
        return { terminate: () => Promise.resolve() };
      },
    },
  };
}

test("terminates running executions of injected retired workflow types", async () => {
  const queries: string[] = [];
  const terminated: string[] = [];
  const client = {
    workflow: {
      list({ query }: { query: string }) {
        queries.push(query);
        return (async function* () {
          yield { workflowId: "retired-workflow", runId: "retired-run" };
        })();
      },
      getHandle(workflowId: string, runId: string) {
        return {
          terminate: async (reason = "") => {
            terminated.push(`${workflowId}/${runId}: ${reason}`);
          },
        };
      },
    },
  };

  // "dev" reconciles every namespace, so this covers the whole injected list.
  await terminateRetiredWorkflowExecutions(client, "dev", RETIRED_FIXTURE);

  expect(queries).toEqual([
    'WorkflowType = "retiredProdWorkflow" AND ExecutionStatus = "Running"',
    'WorkflowType = "retiredBetaWorkflow" AND ExecutionStatus = "Running"',
  ]);
  expect(terminated).toEqual(
    Array.from(
      { length: queries.length },
      () =>
        "retired-workflow/retired-run: Workflow type retired; terminating during deployment",
    ),
  );
});

test("terminates a retired workflow in the namespace it actually ran in", async () => {
  // Deleting a Schedule only stops future starts. Existing runs still need
  // termination in the namespace where they started.
  const queries: string[] = [];
  await terminateRetiredWorkflowExecutions(
    createWorkflowQueryRecorder(queries),
    "beta",
    RETIRED_FIXTURE,
  );

  expect(queries).toEqual([
    'WorkflowType = "retiredBetaWorkflow" AND ExecutionStatus = "Running"',
  ]);

  const prodQueries: string[] = [];
  await terminateRetiredWorkflowExecutions(
    createWorkflowQueryRecorder(prodQueries),
    "prod",
    RETIRED_FIXTURE,
  );
  expect(prodQueries).toEqual([
    'WorkflowType = "retiredProdWorkflow" AND ExecutionStatus = "Running"',
  ]);
});

test("terminates workflows for schedules being removed", async () => {
  const queries: string[] = [];
  await terminateRetiredWorkflowExecutions(
    createWorkflowQueryRecorder(queries),
    "prod",
  );

  expect(queries).toEqual([
    'WorkflowType = "runVeleroR2OrphanAuditWorkflow" AND ExecutionStatus = "Running"',
    'WorkflowType = "syncGolinks" AND ExecutionStatus = "Running"',
    'WorkflowType = "reconcileStormCompanionsWorkflow" AND ExecutionStatus = "Running"',
    'WorkflowType = "runTasknotesCanary" AND ExecutionStatus = "Running"',
    'WorkflowType = "runGlitterCorpusDaily" AND ExecutionStatus = "Running"',
    'WorkflowType = "runGlitterCorpusInventory" AND ExecutionStatus = "Running"',
    'WorkflowType = "runGlitterCorpusBackfill" AND ExecutionStatus = "Running"',
    'WorkflowType = "runGlitterCorpusChannelBackfill" AND ExecutionStatus = "Running"',
    'WorkflowType = "runGlitterCorpusChannelOverlap" AND ExecutionStatus = "Running"',
    'WorkflowType = "runBrimArchiveRefresh" AND ExecutionStatus = "Running"',
    'WorkflowType = "runLlmArchiveIndex" AND ExecutionStatus = "Running"',
    'WorkflowType = "runImageRefreshWorkflow" AND ExecutionStatus = "Running"',
    'WorkflowType = "runImageRefreshServiceWorkflow" AND ExecutionStatus = "Running"',
    'WorkflowType = "recoverTerminalImageRefreshWorkflow" AND ExecutionStatus = "Running"',
  ]);
});

test("retired Scout MVP tally refresh schedules have no active producer in either namespace", () => {
  for (const [id, namespace] of [
    ["scout-prod-mvp-tally-refresh", "prod"],
    ["scout-beta-mvp-tally-refresh", "beta"],
  ] as const) {
    expect(SCHEDULES.some((schedule) => schedule.id === id)).toBe(false);
    expect(DELETED_SCHEDULES).toContainEqual({ id, namespace });
  }
});

describe("Glitter context refresh schedule", () => {
  test("uses the Workflow queue and remains paused through credential setup", () => {
    const schedule = findScheduleById("glitter-context-refresh-weekly");
    expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
    expect(schedule.timing).toEqual({
      kind: "cron",
      expression: "0 11 * * 1",
      timezone: "America/Los_Angeles",
    });
    expect(schedule.args).toEqual([{ maxEstimatedCostUsd: 10 }]);
    expect(schedule.workflowExecutionTimeout).toBe("15 hours");
    expect(schedule.requiredEnvironment).toContain("LLM_GATEWAY_API_KEY");
    expect(schedule.requiredEnvironment).not.toContain("OPENAI_API_KEY");
    expect(buildScheduleState(schedule, {}).paused).toBe(true);
    expect(
      buildScheduleState(schedule, configuredEnvironment(schedule)),
    ).toEqual({
      paused: true,
      note: "Awaiting credentialed dry-run against the first approved complete snapshot",
    });
  });

  test("preserves the operator unpause after acceptance", () => {
    const schedule = findScheduleById("glitter-context-refresh-weekly");
    expect(
      buildScheduleState(schedule, configuredEnvironment(schedule), {
        paused: false,
      }),
    ).toEqual({ paused: false });
  });
});

describe("homelab daily audit schedule config", () => {
  test("uses deterministic collectors with a bounded timeout", () => {
    const schedule = SCHEDULES.find(
      (candidate) => candidate.id === "homelab-audit-daily",
    );
    if (schedule === undefined) {
      throw new Error("Missing homelab-audit-daily schedule");
    }
    expect(schedule.workflowExecutionTimeout).toBe("50 minutes");
    expect(schedule.args).toEqual([{}]);
  });
});

describe("site health daily audit schedule config", () => {
  test("runs daily at 06:15 Pacific on the shared Workflow queue", () => {
    expect(findScheduleById("site-health-audit-daily")).toMatchObject({
      namespace: "prod",
      workflowType: "runSiteHealthAudit",
      args: [],
      timing: {
        kind: "cron",
        expression: "15 6 * * *",
        timezone: "America/Los_Angeles",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "10 minutes",
    });
  });
});

describe("Apple ASC daily audit schedule config", () => {
  test("runs daily in UTC on the shared Workflow queue and lifts its rollout pause", () => {
    const schedule = findScheduleById("apple-asc-audit-daily");
    expect(schedule).toMatchObject({
      namespace: "prod",
      workflowType: "runAppleAscAudit",
      args: [],
      timing: {
        kind: "cron",
        expression: "0 14 * * *",
        timezone: "UTC",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "15 minutes",
    });
    expect(buildScheduleState(schedule, {})).toEqual({ paused: false });
    expect(
      buildScheduleState(
        schedule,
        {},
        {
          paused: true,
          note: "Awaiting Temporal workflow/infra-worker rollout with runAppleAscAudit and App Store Connect credentials",
        },
      ),
    ).toEqual({ paused: false });
    expect(
      buildScheduleState(schedule, {}, { paused: true, note: "operator hold" }),
    ).toEqual({ paused: true, note: "operator hold" });
  });
});

describe("web insights daily monitor schedule config", () => {
  test("runs daily at 06:45 Pacific on the shared Workflow queue", () => {
    expect(findScheduleById("web-insights-monitor-daily")).toMatchObject({
      namespace: "prod",
      workflowType: "runWebInsightsMonitor",
      args: [],
      timing: {
        kind: "cron",
        expression: "45 6 * * *",
        timezone: "America/Los_Angeles",
      },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      workflowExecutionTimeout: "15 minutes",
    });
  });
});

describe("home clock", () => {
  test.each(["vacuum-9am", "vacuum-12pm", "vacuum-5pm"])(
    "%s retains its identity and operator pause when its clock shifts",
    (id) => {
      const schedule = findScheduleById(id);
      expect(DELETED_SCHEDULE_IDS).not.toContain(id);
      expect(
        buildScheduleState(
          schedule,
          {},
          {
            paused: true,
            note: "operator pause",
          },
        ),
      ).toEqual({ paused: true, note: "operator pause" });
    },
  );

  test.each([
    ["good-morning-weekday-preheat", "0 7 * * 1-5"],
    ["good-morning-weekend-preheat", "0 7 * * 0,6"],
    ["good-morning-weekday-wake", "0 8 * * 1-5"],
    ["good-morning-weekend-wake", "0 8 * * 0,6"],
    ["good-morning-weekday-up", "15 8 * * 1-5"],
    ["good-morning-weekend-up", "15 8 * * 0,6"],
    ["climate-sleep-setback", "0 0 * * *"],
    ["climate-day-start", "0 7 * * *"],
    ["climate-wake-reassert", "0 8 * * *"],
    ["vacuum-9am", "0 8 * * *"],
    ["vacuum-12pm", "0 11 * * *"],
    ["vacuum-5pm", "0 16 * * *"],
    ["homelab-audit-daily", "30 5 * * *"],
    ["deps-summary-weekly", "0 8 * * 1"],
  ])("%s uses cron %s in Los Angeles", (id, expression) => {
    const schedule = findScheduleById(id);
    expect(schedule.timing).toEqual({
      kind: "cron",
      expression,
      timezone: "America/Los_Angeles",
    });
  });
});

describe("catchup window policy", () => {
  test.each([
    "vacuum-9am",
    "vacuum-12pm",
    "vacuum-5pm",
    "good-morning-weekday-preheat",
    "good-morning-weekday-wake",
    "good-morning-weekday-up",
    "good-morning-weekend-preheat",
    "good-morning-weekend-wake",
    "good-morning-weekend-up",
    "climate-sleep-setback",
    "climate-day-start",
    "climate-wake-reassert",
  ])("time-of-day home schedule %s gets the tight 5-minute window", (id) => {
    expect(buildSchedulePolicies(findScheduleById(id)).catchupWindow).toBe(
      "5 minutes",
    );
  });

  test.each([
    "dns-audit-daily",
    "site-health-audit-daily",
    "apple-asc-audit-daily",
    "web-insights-monitor-daily",
    "homelab-audit-daily",
    "zfs-maintenance-weekly",
    "deps-summary-weekly",
    "scout-data-dragon-version-check",
  ])("report/maintenance schedule %s inherits the relaxed window", (id) => {
    expect(buildSchedulePolicies(findScheduleById(id)).catchupWindow).toBe(
      "1 hour",
    );
  });

  test("tight window is strictly shorter than the relaxed default", () => {
    const tight = buildSchedulePolicies(
      findScheduleById("vacuum-9am"),
    ).catchupWindow;
    const relaxed = buildSchedulePolicies(
      findScheduleById("dns-audit-daily"),
    ).catchupWindow;
    expect(durationToMs(tight)).toBeLessThan(durationToMs(relaxed));
  });

  test("every schedule resolves to a positive catchup window", () => {
    for (const schedule of SCHEDULES) {
      expect(
        durationToMs(buildSchedulePolicies(schedule).catchupWindow),
      ).toBeGreaterThan(0);
    }
  });
});

describe("orphan schedule detection", () => {
  const declaredIds = new Set(SCHEDULES.map((schedule) => schedule.id));
  const deletedIds = new Set<string>(DELETED_SCHEDULE_IDS);

  test("declared schedules are never flagged as orphans", () => {
    for (const schedule of SCHEDULES) {
      expect(
        isOrphanSchedule({
          scheduleId: schedule.id,
          memo: undefined,
          namespace: schedule.namespace,
          declaredIds,
          deletedIds,
        }),
      ).toBe(false);
    }
  });

  test("ids on the delete allow-list are never flagged as orphans", () => {
    for (const id of DELETED_SCHEDULE_IDS) {
      expect(
        isOrphanSchedule({
          scheduleId: id,
          memo: undefined,
          namespace: "prod",
          declaredIds,
          deletedIds,
        }),
      ).toBe(false);
    }
  });

  test("dynamic agent-task schedules are never flagged as orphans", () => {
    // Auto-generated id prefix (agentTaskScheduleId) — exempt even without memo,
    // covering schedules created before the dynamic memo marker existed.
    expect(
      isOrphanSchedule({
        scheduleId: "agent-task-foo-abc123",
        memo: undefined,
        namespace: "prod",
        declaredIds,
        deletedIds,
      }),
    ).toBe(false);
    // A custom scheduleId passed via the /agent-tasks API has no `agent-task-`
    // prefix, so it relies on the dynamic memo marker stamped at creation.
    expect(
      isOrphanSchedule({
        scheduleId: "recheck-birmel-metrics",
        memo: DYNAMIC_AGENT_TASK_MEMO,
        namespace: "prod",
        declaredIds,
        deletedIds,
      }),
    ).toBe(false);
  });

  test("dynamic agent-task schedules outside prod are namespace drift", () => {
    expect(
      isOrphanSchedule({
        scheduleId: "agent-task-foo-abc123",
        memo: DYNAMIC_AGENT_TASK_MEMO,
        namespace: "beta",
        declaredIds,
        deletedIds,
      }),
    ).toBe(true);
    expect(
      isOrphanSchedule({
        scheduleId: "agent-task-foo-abc123",
        memo: DYNAMIC_AGENT_TASK_MEMO,
        namespace: "dev",
        declaredIds,
        deletedIds,
      }),
    ).toBe(false);
  });

  test("undeclared durable-chat schedules are production drift", () => {
    expect(
      isOrphanSchedule({
        scheduleId: "agent-chat-morning-review",
        memo: undefined,
        namespace: "prod",
        declaredIds,
        deletedIds,
      }),
    ).toBe(true);
    expect(
      isOrphanSchedule({
        scheduleId: "morning-review",
        memo: { chatId: "morning-review" },
        namespace: "prod",
        declaredIds,
        deletedIds,
      }),
    ).toBe(true);
  });

  test("a declared agent-task schedule removed from SCHEDULES is still flagged", () => {
    // Regression guard: a *declared*, source-controlled schedule that runs
    // agentTaskWorkflow must NOT be silently exempted merely because of its
    // workflow type. If removed from SCHEDULES without being added to
    // DELETED_SCHEDULE_IDS — and it has neither the generated prefix nor the
    // dynamic memo marker — the orphan gauge must catch it.
    expect(
      isOrphanSchedule({
        scheduleId: "declared-report-investigation",
        memo: undefined,
        namespace: "prod",
        declaredIds: new Set<string>(),
        deletedIds: new Set<string>(),
      }),
    ).toBe(true);
  });

  test("a custom-id agent-task schedule without the memo marker is flagged", () => {
    // The workflow type alone no longer exempts a schedule; a custom-id dynamic
    // schedule that predates (or is missing) the marker surfaces as an orphan so
    // the gap that hid declared agent-task schedules can't reopen.
    expect(
      isOrphanSchedule({
        scheduleId: "recheck-birmel-metrics",
        memo: undefined,
        namespace: "prod",
        declaredIds,
        deletedIds,
      }),
    ).toBe(true);
  });

  test("a live schedule absent from source and the delete list is an orphan", () => {
    expect(
      isOrphanSchedule({
        scheduleId: "some-removed-schedule",
        memo: undefined,
        namespace: "prod",
        declaredIds,
        deletedIds,
      }),
    ).toBe(true);
  });
});

test("Scout tip refresh registers active with the approved $20 patch cap", () => {
  const schedule = findScheduleById("scout-tip-weekly-refresh");
  expect(schedule).toMatchObject({
    namespace: "prod",
    workflowType: "runScoutTipRefresh",
    overlap: ScheduleOverlapPolicy.SKIP,
    args: [
      {
        model: "claude-sonnet-5-5",
        maxCostUsd: 20,
        afterDataDragonVersion: "16.23.1",
      },
    ],
  });
  expect(schedule.initialPauseNote).toBeUndefined();
  const active = buildScheduleState(schedule, {});
  expect(active).toEqual({ paused: false });
  expect(buildScheduleState(schedule, {}, active)).toEqual(active);
  const operatorHold = { paused: true, note: "Paused by operator" };
  expect(buildScheduleState(schedule, {}, operatorHold)).toEqual(operatorHold);
});
