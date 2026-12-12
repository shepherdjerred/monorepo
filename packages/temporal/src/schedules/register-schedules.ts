import type {
  Client,
  ScheduleOverlapPolicy,
  ScheduleUpdateOptions,
} from "@temporalio/client";
import { ScheduleNotFoundError } from "@temporalio/client";
import { WorkflowNotFoundError } from "@temporalio/common";
import {
  detectOrphanSchedules,
  isDynamicAgentTaskSchedule,
  isReconcilableDynamicAgentTaskSchedule,
} from "./reconciliation/orphan-detection.ts";
import { buildScheduleState } from "./schedule-state.ts";
import { CATCHUP_RELAXED, SCHEDULES } from "./schedule-definitions.ts";
import { deleteRetiredSchedules } from "./reconciliation/delete-retired-schedules.ts";
import type { CatchupWindow, ScheduleDefinition } from "./schedule-types.ts";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { AgentTaskInputSchema } from "#shared/agent/agent-task.ts";
import {
  buildExecutionStartMetadata,
  type TemporalBootstrapMetadata,
} from "#shared/execution-metadata.ts";

// SCHEDULES/CATCHUP_* live in ./schedule-definitions.ts and the shared types
// live in ./schedule-types.ts (this file sits at the repo's max-lines cap).
// Import SCHEDULES from
// #schedules/schedule-definitions.ts directly, not from this file — no
// re-export here (custom-rules/no-re-exports).

// Schedules whose workflow type was removed from the bundle. registerSchedules
// deletes these on startup so they stop firing and failing. Explicit removal
// allow-list — NOT a blind prune of "anything not in SCHEDULES", which would
// also delete the ad-hoc/cron agent-task schedules created via the /agent-tasks API.
export const DELETED_SCHEDULE_IDS = [
  "scout-bryan-bucks-analytics",
  "scout-prod-bucks-reconciliation",
  "scout-prod-weekly-bucks-leaderboard",
  "scout-prod-mvp-tally-refresh",
  // CI maintenance schedules renamed off the provider: the id is also the
  // `maintenance_job` metric label the homelab staleness alerts watch, so the
  // old ids must be deleted rather than orphaned or both names would appear to
  // be jobs that stopped reporting.
  "buildkite-bun-cache-gc",
  "buildkite-uv-cache-prune-weekly",
  "buildkite-trivy-db-refresh",
  // The post-merge CI I/O impact report measured one PR against a frozen
  // July-2026 Buildkite cohort. That baseline lives in `buildkite:` recording
  // rules the migration stopped producing, so the comparison can never be
  // reproduced -- and the report's own retirement criteria (seven days and 100
  // builds observed) had already been met. The measurement chain is watched
  // by the `woodpecker-ci-io-*` Prometheus alerts and the CI capacity dashboard.
  "ci-io-post-merge-impact",
  // The daily CI I/O telemetry report emailed a failure whenever CI happened to
  // be idle at run time, so it was noise. The Prometheus recording rules,
  // alerts, and CI capacity dashboard panels it probed remain the signal.
  "ci-io-telemetry-daily",
  // Replaced by the stage-specific Scout competition update Schedules owned
  // by the embedded Scout Workers.
  "scout-competition-updates-minute",
  "good-morning-weekday-early",
  "good-morning-weekend-early",
  // Replaced by the `helm-types-drift-check` CI gate (the generated
  // types are now verified on every PR that touches a generator input, instead
  // of reconciled weekly). The workflow type was removed from the bundle, so
  // this schedule must be deleted or it would keep firing a missing workflow.
  "helm-types-weekly-refresh",
  // The weekly cog-based README project-listing regeneration was removed
  // entirely (the READMEs are hand-maintained now). The workflow type
  // (`runReadmeRefresh`) is no longer in the bundle, so this schedule must be
  // deleted or it would keep firing a missing workflow.
  "readme-refresh-weekly",
  // Alert-remediation workflow removed entirely: in ~1 month it opened 0 PRs
  // (metrics: ~564 `failed`, ~2 `report-only`, 0 `pr-created`). Most
  // Bugsink alerts (absence signals, infra flaps, capacity) aren't fixable by a
  // repo-only PR, so the premise didn't hold. Both ids stay here so the
  // reconciler deletes the live schedules on startup rather than orphaning them.
  "alert-remediation-hourly",
  "alert-remediation-daily",
  // The pokeemerald.wasm download workflow (`runPokeemeraldWasmUpdate`) is gone:
  // the wasm was instead built from source in the (since-removed) CI image build with our
  // customizations (the download fetched an audio-stubbed upstream that lacked
  // them). Delete BOTH the live weekly schedule and the never-removed monthly
  // one (a monthly→weekly rename relic the 2026-06-26 audit caught) so neither
  // keeps firing a workflow that no longer exists in the bundle.
  "pokeemerald-wasm-weekly",
  "pokeemerald-wasm-monthly",
  // The pr-review eval bot (continuous-eval + weekly A/B significance) was
  // removed entirely — its workflow types (`prReviewEvalWorkflow`,
  // `prReviewWeeklySignificanceWorkflow`) are no longer in the bundle. Delete
  // BOTH schedules on startup so the worker stops firing missing workflow
  // types (which would also trip the `temporal_schedule_orphans` gauge). The
  // dedicated `pr_review_eval` Postgres DB and alert group were torn
  // down with them.
  "pr-review-eval-nightly",
  "pr-review-ab-weekly-report",
  // The review-signal collector was removed; delete its live schedule during
  // reconciliation so it cannot continue starting a missing workflow.
  "review-signals-collect",
  // Replaced by per-execution temporal-failure-watch alerts and worker-task
  // health guardrails. Delete the old aggregate alert on worker startup.
  "agent-task-timeout-watch",
  // Monitored complimentary usage on a single OpenAI project. Replaced by
  // `llm-billed-cost-hourly`, which covers every OpenAI project and Anthropic
  // workspace.
  "openai-complimentary-usage-hourly",
  // The Riot tournament lobby poller was retired with the Tournament API
  // integration; its orphaned Schedule kept starting no-op v1 realtime polls
  // every 20 seconds.
  "scout-prod-tournament-lobby-poll",
  // The protobufjs v8 watch retired once @temporalio/proto moved to ^8.
  "protobufjs-v8-watch-weekly",
  // Hall and Duel delivery are V2 notification intents and their legacy
  // outbox tables are dropped. Domain reconciliation remains scheduled.
  "scout-prod-progression-outbox",
  // The Storm's resetting mining world was retired. Both schedules were
  // paused and never started an execution, so no workflow types need draining.
  "the-storm-mining-reset-countdown",
  "the-storm-mining-reset-quarterly",
  // Velero's scheduled backups are the only backup: the SeaweedFS object
  // backup and the Forum database export were retired with their workflows.
  "seaweedfs-backup-six-hourly",
  "seaweedfs-backup-daily",
  "seaweedfs-backup-retention-gc-weekly",
  "storm-forum-beta-backup",
  "storm-forum-prod-backup",
  // Velero moved to Backblaze and the R2 `homelab` bucket was retired, so the
  // R2 orphan-prefix audit has nothing left to inspect.
  "velero-r2-orphan-audit",
  // Replaced by first-party `@shepherdjerred/golink`, which discovers Tailscale
  // ingresses and platform-model sites in-process without a sync workflow.
  "golink-sync",
  // Replaced by `feeds-refresh` and `@shepherdjerred/feeds` startup catalog reconciliation.
  "freshrss-sync-hourly",
  // Replaced by inline per-project event retention in `@shepherdjerred/errors`.
  "bugsink-housekeeping",
  // The Storm's Citizens NPC companions were retired.
  "the-storm-companion-core-hours",
  // The weekly TaskNotes skipped-files canary mailed an all-clear every
  // Monday and had no operator action when healthy. The workflow type is
  // gone from the bundle, so delete the live schedule on startup.
  "tasknotes-skipped-files-canary",
] as const;

/**
 * Retired schedules that did not live in `prod`.
 *
 * `DELETED_SCHEDULES` stamps the list above as `prod`, and reconciliation only
 * deletes entries whose namespace matches the one it is running for — so a
 * beta-only schedule listed there would never actually be deleted.
 */
const DELETED_BETA_SCHEDULE_IDS = [
  "scout-beta-bucks-reconciliation",
  "scout-beta-weekly-bucks-leaderboard",
  "scout-beta-mvp-tally-refresh",
  // Hall and Duel delivery now have V2 intent owners. Domain reconciliation
  // remains scheduled; only the drained legacy delivery job is retired.
  "scout-beta-progression-outbox",
  // Beta twin of scout-prod-tournament-lobby-poll.
  "scout-beta-tournament-lobby-poll",
  // The executor moved to prod; its Scout Activity still targets beta data.
  "scout-bryan-bucks-analytics",
  // Customs live nights were retired with the Discord Activity, so nothing
  // remains to expire and the background-job kind left the Scout contract.
  "scout-beta-custom-nights-expiry",
] as const;

// Schedule deletion prevents future starts but does not stop an execution that
// was already started. The retired workflow types stay on this migration list
// for one reconciliation so the gateway can terminate those executions before
// the queue-owning workers receive a bundle without their handlers.
type RetiredWorkflowType = {
  readonly workflowType: string;
  readonly namespace: TemporalNamespace;
};

const RETIRED_WORKFLOW_TYPES: readonly RetiredWorkflowType[] = [
  { workflowType: "runScoutBryanBucksAnalyticsWorkflow", namespace: "prod" },
  { workflowType: "runScoutBryanBucksAnalyticsWorkflow", namespace: "beta" },
  // Keep terminating this workflow until the live OpenAI schedule above is
  // removed by reconciliation.
  {
    workflowType: "runOpenAiComplimentaryUsageReconciliation",
    namespace: "prod",
  },
  // A run can start after the pre-deploy query but before this reconciliation
  // removes its schedule, so drain it before workers drop the handler.
  { workflowType: "runProtobufWatch", namespace: "prod" },
  // Same drain for the retired daily CI I/O telemetry report.
  { workflowType: "runCiIoTelemetry", namespace: "prod" },
  // Drain the retired SeaweedFS object backup and Forum export.
  { workflowType: "runSeaweedFsBackupWorkflow", namespace: "prod" },
  {
    workflowType: "runSeaweedFsBackupRetentionAndGcWorkflow",
    namespace: "prod",
  },
  { workflowType: "backupStormForumWorkflow", namespace: "prod" },
  // Drain the retired R2 orphan-prefix audit.
  { workflowType: "runVeleroR2OrphanAuditWorkflow", namespace: "prod" },
  // Drain the retired golink-sync workflow replaced by first-party golink.
  { workflowType: "syncGolinks", namespace: "prod" },
  // Drain the retired Storm companions reconciliation workflow.
  { workflowType: "reconcileStormCompanionsWorkflow", namespace: "prod" },
  // Drain the retired TaskNotes skipped-files canary. A run can start after
  // the pre-deploy query but before reconciliation removes its schedule.
  { workflowType: "runTasknotesCanary", namespace: "prod" },
] as const;

export async function terminateRetiredWorkflowExecutions(
  client: {
    workflow: {
      list: (options: { query: string }) => AsyncIterable<{
        workflowId: string;
        runId: string;
      }>;
      getHandle: (
        workflowId: string,
        runId: string,
      ) => { terminate: (reason?: string) => Promise<unknown> };
    };
  },
  namespace: TemporalNamespace,
  retiredTypes: readonly RetiredWorkflowType[] = RETIRED_WORKFLOW_TYPES,
): Promise<void> {
  const retired = retiredTypes.filter(
    (entry) => namespace === "dev" || entry.namespace === namespace,
  );
  for (const { workflowType } of retired) {
    const query = `WorkflowType = "${workflowType}" AND ExecutionStatus = "Running"`;
    for await (const execution of client.workflow.list({ query })) {
      try {
        await client.workflow
          .getHandle(execution.workflowId, execution.runId)
          .terminate("Workflow type retired; terminating during deployment");
        console.warn(
          `Terminated retired workflow: ${workflowType} ${execution.workflowId}/${execution.runId}`,
        );
      } catch (error: unknown) {
        // Visibility is eventually consistent; a run can finish between the
        // list and terminate calls. A missing execution is already in the
        // desired terminal state, while all other errors must fail startup.
        if (!(error instanceof WorkflowNotFoundError)) {
          throw error;
        }
      }
    }
  }
}

async function pauseLegacyClaudeSchedules(client: Client): Promise<void> {
  for await (const schedule of client.schedule.list()) {
    if (!isDynamicAgentTaskSchedule(schedule.scheduleId, schedule.memo)) {
      continue;
    }
    const action = schedule.action;
    if (action?.type !== "startWorkflow") continue;
    if (action.workflowType !== "agentTaskWorkflow") continue;
    const description = await client.schedule
      .getHandle(schedule.scheduleId)
      .describe();
    if (description.action.workflowType !== "agentTaskWorkflow") continue;
    const input = AgentTaskInputSchema.safeParse(description.action.args?.[0]);
    if (!input.success || input.data.provider !== "claude") continue;
    await client.schedule
      .getHandle(schedule.scheduleId)
      .pause(
        "Claude agent tasks no longer execute; resubmit this task with provider codex",
      );
    console.warn(
      `Paused legacy Claude agent-task schedule: ${schedule.scheduleId}`,
    );
  }
}

export const DELETED_SCHEDULES = [
  ...DELETED_SCHEDULE_IDS.map((id) => ({ id, namespace: "prod" as const })),
  ...DELETED_BETA_SCHEDULE_IDS.map((id) => ({
    id,
    namespace: "beta" as const,
  })),
];

export function buildSchedulePolicies(schedule: ScheduleDefinition): {
  overlap: ScheduleOverlapPolicy;
  // CatchupWindow (not `Duration`): the resolved value is always one of the two
  // literal tiers, and `Duration` is error-typed under CI's Node16 `ms`
  // resolution. Both literals are valid Temporal Durations at the call site.
  catchupWindow: CatchupWindow;
} {
  return {
    overlap: schedule.overlap,
    catchupWindow: schedule.catchupWindow ?? CATCHUP_RELAXED,
  };
}

function buildScheduleConfiguration(
  schedule: ScheduleDefinition,
  bootstrap: TemporalBootstrapMetadata,
) {
  const executionMetadata = buildExecutionStartMetadata({
    bootstrap,
    workflowType: schedule.workflowType,
    taskQueue: schedule.taskQueue,
    trigger: "schedule",
    summary: `Run ${schedule.workflowType}`,
    description: schedule.memo,
  });
  return {
    spec:
      schedule.timing.kind === "cron"
        ? {
            cronExpressions: [schedule.timing.expression],
            timezone: schedule.timing.timezone,
          }
        : {
            intervals: [
              {
                every: schedule.timing.every,
                ...(schedule.timing.offset === undefined
                  ? {}
                  : { offset: schedule.timing.offset }),
              },
            ],
          },
    action: {
      type: "startWorkflow" as const,
      workflowType: schedule.workflowType,
      args: schedule.args,
      taskQueue: schedule.taskQueue,
      memo: { description: schedule.memo },
      ...executionMetadata,
      ...(schedule.workflowExecutionTimeout === undefined
        ? {}
        : { workflowExecutionTimeout: schedule.workflowExecutionTimeout }),
    },
    policies: buildSchedulePolicies(schedule),
  };
}

export function routeDynamicAgentTaskSchedule(
  schedule: ScheduleUpdateOptions,
  bootstrap: TemporalBootstrapMetadata,
): ScheduleUpdateOptions {
  if (schedule.action.workflowType !== "agentTaskWorkflow") {
    throw new Error("Dynamic agent-task schedule must start agentTaskWorkflow");
  }
  // Reconciliation is the only place an existing (pre-metadata) dynamic
  // agent-task schedule is rewritten, so stamp the same
  // Environment/Domain/Trigger/ReleaseCommit attributes and UI summary/details
  // that agent-task-scheduler.ts now gives newly created ones — otherwise a
  // schedule created before this rollout keeps missing metadata forever.
  const executionMetadata = buildExecutionStartMetadata({
    bootstrap,
    workflowType: "agentTaskWorkflow",
    taskQueue: TASK_QUEUES.WORKFLOWS,
    trigger: "schedule",
    summary: "Run agentTaskWorkflow",
    description: "Recurring agent task scheduled via the agent-task API.",
  });
  return {
    ...schedule,
    action: {
      ...schedule.action,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      ...executionMetadata,
    },
  };
}

export async function reconcileDynamicAgentTaskSchedules(
  scheduleClient: {
    list: () => AsyncIterable<{
      scheduleId: string;
      memo?: Record<string, unknown>;
    }>;
    getHandle: (id: string) => {
      update: (
        updater: (prev: ScheduleUpdateOptions) => ScheduleUpdateOptions,
      ) => Promise<unknown>;
    };
  },
  declaredIds: ReadonlySet<string>,
  bootstrap: TemporalBootstrapMetadata,
): Promise<void> {
  for await (const summary of scheduleClient.list()) {
    if (
      !isReconcilableDynamicAgentTaskSchedule(
        summary.scheduleId,
        summary.memo,
        declaredIds,
      )
    ) {
      continue;
    }
    try {
      await scheduleClient
        .getHandle(summary.scheduleId)
        .update((prev) => routeDynamicAgentTaskSchedule(prev, bootstrap));
      console.warn(
        `Updated dynamic agent-task schedule: ${summary.scheduleId}`,
      );
    } catch (error: unknown) {
      // A user can delete a dynamic schedule after visibility lists it.
      // Missing is already reconciled; authorization and other failures aren't.
      if (!(error instanceof ScheduleNotFoundError)) throw error;
      console.warn(
        `Dynamic agent-task schedule disappeared: ${summary.scheduleId}`,
      );
    }
  }
}

export async function registerSchedules(
  client: Client,
  options: {
    bootstrap: TemporalBootstrapMetadata;
    namespace: TemporalNamespace;
    validateLocalEnvironment?: boolean;
  },
): Promise<void> {
  const scheduleClient = client.schedule;
  const validateLocalEnvironment = options.validateLocalEnvironment ?? true;
  const schedules = SCHEDULES.filter(
    (schedule) =>
      options.namespace === "dev" || schedule.namespace === options.namespace,
  );
  const deletedSchedules = DELETED_SCHEDULES.filter(
    (schedule) =>
      options.namespace === "dev" || schedule.namespace === options.namespace,
  );
  const declaredIds = new Set(schedules.map((schedule) => schedule.id));

  await deleteRetiredSchedules(
    scheduleClient,
    deletedSchedules,
    options.namespace,
  );

  // Dynamic schedules are intentionally absent from SCHEDULES, but their next
  // action must move with the deterministic Workflow Worker. Reconcile every
  // owned schedule before evaluating whether legacy Workflow pollers can drain.
  // declaredIds is passed so a schedule that was promoted out of the dynamic
  // set and into SCHEDULES is skipped despite its immutable creation-time memo
  // marker — see isReconcilableDynamicAgentTaskSchedule.
  await reconcileDynamicAgentTaskSchedules(
    scheduleClient,
    declaredIds,
    options.bootstrap,
  );
  // Namespace-scoped, not prod-only: a retired workflow terminates in the
  // namespace it actually ran in.
  await terminateRetiredWorkflowExecutions(client, options.namespace);

  for (const schedule of schedules) {
    const handle = scheduleClient.getHandle(schedule.id);
    try {
      // Update the existing schedule
      await handle.update((prev) => ({
        ...prev,
        ...buildScheduleConfiguration(schedule, options.bootstrap),
        state: buildScheduleState(
          schedule,
          Bun.env,
          prev.state,
          validateLocalEnvironment,
        ),
      }));

      console.warn(`Updated schedule: ${schedule.id}`);
    } catch (error: unknown) {
      if (!(error instanceof ScheduleNotFoundError)) {
        throw error;
      }
      // Schedule doesn't exist yet — create it
      await scheduleClient.create({
        scheduleId: schedule.id,
        ...buildScheduleConfiguration(schedule, options.bootstrap),
        memo: { description: schedule.memo },
        state: buildScheduleState(
          schedule,
          Bun.env,
          undefined,
          validateLocalEnvironment,
        ),
      });

      console.warn(`Created schedule: ${schedule.id}`);
    }
  }
  if (options.namespace === "prod") {
    await pauseLegacyClaudeSchedules(client);
  }
  // After reconciling the declared set, surface any live schedule that is no
  // longer represented in source (renamed/removed but not added to the delete
  // list). Non-fatal — see detectOrphanSchedules.
  await detectOrphanSchedules(
    scheduleClient,
    options.namespace,
    declaredIds,
    new Set(deletedSchedules.map((schedule) => schedule.id)),
  );
}
