import type {
  Client,
  ScheduleOverlapPolicy,
  ScheduleUpdateOptions,
} from "@temporalio/client";
import { ScheduleNotFoundError } from "@temporalio/client";
import { WorkflowNotFoundError } from "@temporalio/common";
import {
  detectOrphanSchedules,
  isReconcilableDynamicAgentTaskSchedule,
} from "./reconciliation/orphan-detection.ts";
import { buildScheduleState } from "./schedule-state.ts";
import { CATCHUP_RELAXED, SCHEDULES } from "./schedule-definitions.ts";
import { deleteRetiredSchedules } from "./reconciliation/delete-retired-schedules.ts";
import type { CatchupWindow, ScheduleDefinition } from "./schedule-types.ts";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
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
  "scout-prod-mvp-tally-refresh",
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
  // Generalized into one `discord-archive-daily-<guild>` schedule per guild
  // profile; the corpus workflow types were renamed to `runDiscordArchive*`.
  "glitter-corpus-daily",
  // Brim archive sync was retired after llm-gateway superseded Brim's archive.
  "brim-archive-refresh",
  // Legacy Hub /traces S3 index sync retired after llm-gateway backfill.
  "llm-archive-index",
  // Images now install OS packages from one dated archive
  // (ci/scripts/apt-snapshot.sh), so nothing rebuilds them to refresh packages.
  "image-os-package-refresh-weekly",
] as const;

/**
 * Retired schedules that did not live in `prod`.
 *
 * `DELETED_SCHEDULES` stamps the list above as `prod`, and reconciliation only
 * deletes entries whose namespace matches the one it is running for — so a
 * beta-only schedule listed there would never actually be deleted.
 */
const DELETED_BETA_SCHEDULE_IDS = ["scout-beta-mvp-tally-refresh"] as const;

// Schedule deletion prevents future starts but does not stop an execution that
// was already started. The retired workflow types stay on this migration list
// for one reconciliation so the gateway can terminate those executions before
// the queue-owning workers receive a bundle without their handlers.
type RetiredWorkflowType = {
  readonly workflowType: string;
  readonly namespace: TemporalNamespace;
};

const RETIRED_WORKFLOW_TYPES: readonly RetiredWorkflowType[] = [
  // Drain the retired R2 orphan-prefix audit.
  { workflowType: "runVeleroR2OrphanAuditWorkflow", namespace: "prod" },
  // Drain the retired golink-sync workflow replaced by first-party golink.
  { workflowType: "syncGolinks", namespace: "prod" },
  // Drain the retired Storm companions reconciliation workflow.
  { workflowType: "reconcileStormCompanionsWorkflow", namespace: "prod" },
  // Drain the retired TaskNotes skipped-files canary. A run can start after
  // the pre-deploy query but before reconciliation removes its schedule.
  { workflowType: "runTasknotesCanary", namespace: "prod" },
  // Drain the retired single-guild Glitter corpus capture. These types were
  // renamed to runDiscordArchive*; an execution started under the old names
  // has no handler in the new bundle and must not outlive the deploy.
  { workflowType: "runGlitterCorpusDaily", namespace: "prod" },
  { workflowType: "runGlitterCorpusInventory", namespace: "prod" },
  { workflowType: "runGlitterCorpusBackfill", namespace: "prod" },
  { workflowType: "runGlitterCorpusChannelBackfill", namespace: "prod" },
  { workflowType: "runGlitterCorpusChannelOverlap", namespace: "prod" },
  { workflowType: "runBrimArchiveRefresh", namespace: "prod" },
  { workflowType: "runLlmArchiveIndex", namespace: "prod" },
  // Drain the retired image OS-package refresh.
  { workflowType: "runImageRefreshWorkflow", namespace: "prod" },
  { workflowType: "runImageRefreshServiceWorkflow", namespace: "prod" },
  { workflowType: "recoverTerminalImageRefreshWorkflow", namespace: "prod" },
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
