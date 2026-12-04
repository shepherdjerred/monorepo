import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { schedulesInNamespace } from "./schedule-types.ts";

export const EARLY_SCHEDULES = schedulesInNamespace("prod", [
  {
    id: "brim-archive-refresh",
    workflowType: "runBrimArchiveRefresh",
    args: [],
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "195 minutes",
    memo: "Refresh Brim's private history index from the encrypted workstation archive",
    initialPauseNote:
      "Awaiting published Brim service, its read-only archive grant, and a compatible workflow worker",
  },
  {
    id: "agent-delivery-sync",
    workflowType: "runAgentDeliverySync",
    args: [],
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "5 minutes",
    memo: "Reconcile Delivery builds/deployments into packages/agents transitive links and sweep stale agents",
    initialPauseNote:
      "Awaiting published packages/agents service, AGENTS_SCHEDULER_TOKEN, and a compatible workflow worker",
  },
  {
    namespace: "beta",
    id: "daily-notification-policy-canary",
    workflowType: "runDailyNotificationCanary",
    args: [{ condition: "attention" }],
    timing: { kind: "interval", every: "24 hours" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "15 minutes",
    initialPauseNote:
      "Operator-triggered notification acceptance; keep recurring delivery paused",
    memo: "Explicit beta notification rehearsal; never assesses production health",
  },
  {
    id: "llm-billed-cost-hourly",
    workflowType: "runLlmBilledCostReconciliation",
    args: [],
    timing: {
      kind: "cron",
      expression: "17 * * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
    memo: "Hourly billed-spend reconciliation from the OpenAI and Anthropic cost reports, per project and workspace",
    // Registered paused: stable workers do not register this Workflow, so a
    // schedule run could reach an incompatible stable worker and fail before
    // the candidate receives 100% of traffic. Unpause once it reaches 100%.
    initialPauseNote:
      "Awaiting 100% candidate traffic for runLlmBilledCostReconciliation; stable workers do not register this Workflow",
  },
  {
    id: "external-account-monitoring",
    workflowType: "runExternalAccountMonitoring",
    args: [],
    timing: {
      kind: "cron",
      expression: "23 */6 * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
    memo: "Every-6-hour Anti-Captcha balance and AirVPN subscription expiry poll",
    initialPauseNote:
      "Awaiting 100% candidate traffic for runExternalAccountMonitoring; stable workers do not register this Workflow",
  },
  {
    id: "report-freshness-monitor",
    workflowType: "monitorReportFreshness",
    args: [],
    timing: {
      kind: "cron",
      expression: "*/15 * * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "20 minutes",
    memo: "Every-15-minute accepted report heartbeat freshness monitor",
  },
  {
    id: "fetcher-skill-capped",
    workflowType: "fetchSkillCappedManifest",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 5 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "5 minutes",
    memo: "Fetch Better Skill Capped manifest from Firestore and upload to S3 (daily at 05:00 PT)",
  },
  {
    id: "feeds-refresh",
    workflowType: "runFeedsRefreshWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "13,43 * * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "5 minutes",
    memo: "Every-30-minute @shepherdjerred/feeds upstream RSS/Atom refresh",
    initialPauseNote:
      "Awaiting 100% candidate traffic for runFeedsRefreshWorkflow; stable workers do not register this Workflow",
  },
  {
    id: "flag-inventory-sync",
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
    memo: "Create missing managed Flags definitions, then alert on remaining inventory drift",
  },
  {
    id: "ci-bun-cache-gc",
    workflowType: "runBunCacheGcWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "*/5 * * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 15-minute attempts plus exponential backoff and workflow overhead.
    workflowExecutionTimeout: "1 hour",
    memo: "Every-five-minute Bun cache GC on the CI node",
  },
  {
    id: "turbo-cache-clean-daily",
    workflowType: "runTurboCacheCleanWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "30 2 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "30 minutes",
    memo: "Daily deletion of monorepo Turbo cache artifacts unused for 14 days",
  },
  {
    id: "deps-summary-weekly",
    workflowType: "generateDependencySummary",
    args: [7],
    timing: {
      kind: "cron",
      expression: "0 9 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three sequential 10-minute activities can each use three attempts;
    // delivery and checkpoint persistence also retry. Keep enough headroom for
    // the complete retry budget so a valid report is not killed before receipt.
    workflowExecutionTimeout: "3 hours",
    memo: "Weekly dependency summary email",
  },
  {
    id: "tasknotes-skipped-files-canary",
    workflowType: "runTasknotesCanary",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 9 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "20 minutes",
    memo: "Weekly typed TaskNotes engine, pod, skipped-file, and accepted task-count baseline check",
  },
  {
    id: "dns-audit-daily",
    workflowType: "runDnsAudit",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 6 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "5 minutes",
    memo: "Daily DNS record audit (SPF, DMARC, MX)",
  },
  {
    id: "homelab-crd-imports-daily",
    workflowType: "runHomelabCrdImportsRefresh",
    args: [],
    // 05:30 PT — between fetcher (05:00) and dns-audit (06:00). CRD
    // drift is time-coupled (operator chart bumps ArgoCD-synced after
    // Renovate merges land), so only a schedule can see it — no CI gate runs
    // when the cluster changes.
    timing: {
      kind: "cron",
      expression: "30 5 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "45 minutes",
    memo: "Daily cdk8s CRD-import refresh — regenerates generated/imports from the live cluster CRDs and opens a PR on drift",
  },
  {
    id: "dpp-pokeemerald-data-daily",
    workflowType: "runPokeemeraldDataRefresh",
    args: [],
    // 04:30 PT — between scout-image-gc (04:00) and fetcher (05:00).
    // Steady state is no-diff; the job opens a regen PR after a pinned
    // pokeemerald or knowledge source advances (hosted Renovate cannot run
    // the generators inside its own PR).
    timing: {
      kind: "cron",
      expression: "30 4 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "30 minutes",
    memo: "Daily pokeemerald data refresh — regenerates committed species/map tables and the pinned knowledge corpus, opens a PR on drift",
  },
  {
    id: "homelab-audit-daily",
    workflowType: "runHomelabAuditWorkflow",
    args: [{}],
    // 06:30 PT — staggered after dns-audit-daily (06:00). Lands in inbox
    // before goodMorningEarly (07:00 weekdays / 08:00 weekends) fires.
    timing: {
      kind: "cron",
      expression: "30 6 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "50 minutes",
    memo: "Deterministic daily homelab health check with evidence-backed report delivery",
  },
  {
    id: "ops-snapshot",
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
    // Two 60s collector attempts run in parallel, then up to three 30s
    // publish attempts with backoff: about four minutes in the worst case,
    // inside one five-minute cadence.
    workflowExecutionTimeout: "5 minutes",
    memo: "Every-five-minute ops overview snapshot collection and dashboard ingest",
  },
  {
    id: "ops-digest-daily",
    workflowType: "runOpsDigest",
    args: [{ kind: "daily" }],
    timing: {
      kind: "cron",
      expression: "30 7 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 2m trigger attempts plus backoff; the dashboard is idempotent
    // per period, so a late or retried trigger never sends twice.
    workflowExecutionTimeout: "10 minutes",
    memo: "Daily ops digest email trigger (the dashboard renders and sends)",
  },
  {
    id: "ops-digest-weekly",
    workflowType: "runOpsDigest",
    args: [{ kind: "weekly" }],
    timing: {
      kind: "cron",
      expression: "0 8 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
    memo: "Weekly ops review digest email trigger (the dashboard renders and sends)",
  },
  {
    id: "renovate-delta-enrichment",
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
    memo: "Every-30-minute Renovate dependency version-delta synthesis and S3 index update",
    initialPauseNote:
      "Awaiting 100% candidate traffic for runRenovateDeltaEnrichment; stable workers do not register this Workflow",
  },
  {
    id: "renovate-ranking-daily",
    workflowType: "runDailyRenovateRanking",
    args: [],
    timing: {
      kind: "cron",
      expression: "15 3 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "2 hours",
    initialPauseNote:
      "Requires Renovate lookup canary on the registered repo worker and Hub readback",
    memo: "Rank the complete daily Renovate backlog for Hub and bundle dispatch",
  },
  {
    id: "renovate-bundle-dispatch",
    workflowType: "runRenovateBundleDispatch",
    args: [],
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // A bundle and its single-candidate retry can each use two one-hour
    // Activities. Admission and publication each have six minutes.
    workflowExecutionTimeout: "255 minutes",
    initialPauseNote:
      "Requires local bundle preview, one live exact-head Woodpecker receipt, and duplicate-run readback",
    memo: "Drain aged, needed dependency upgrades when Woodpecker can admit verified bundles",
  },
  {
    id: "llm-archive-index",
    workflowType: "runLlmArchiveIndex",
    args: [{}],
    timing: {
      kind: "cron",
      expression: "*/15 * * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "25 minutes",
    memo: "Every-15-minute SeaweedFS llm-archive S3 metadata sync into Hub SQLite index",
    initialPauseNote:
      "Awaiting 100% candidate traffic for runLlmArchiveIndex; stable workers do not register this Workflow",
  },
]);
