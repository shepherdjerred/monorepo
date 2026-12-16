import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { GLITTER_CORPUS_STORAGE_ENV } from "./glitter-schedule-environment.ts";
import { EARLY_SCHEDULES } from "./schedule-definitions-early.ts";
import {
  SCOUT_CHAMPION_META_REFRESH_CONFIG,
  SCOUT_LANE_PRIOR_UPDATE_CONFIG,
} from "./schedule-payloads.ts";
import { SECURITY_SCHEDULES } from "./security-schedule-definitions.ts";
import {
  schedulesInNamespace,
  type ScheduleDefinition,
} from "./schedule-types.ts";
import { SCOUT_SCHEDULES } from "./scout-schedule-definitions.ts";
import { MINECRAFT_SCHEDULES } from "./minecraft-schedule-definitions.ts";
import { STORM_FORUM_SCHEDULES } from "./storm-forum-schedule-definitions.ts";
import { AGENT_CHAT_SCHEDULES } from "./agent-chat-schedule-definitions.ts";
import { CI_SCHEDULES } from "./ci/definition.ts";
import { OPS_CI_DASHBOARD_SCHEDULES } from "./ops-ci-dashboard.ts";
import { ARTIFACTS_CLEANUP_SCHEDULE } from "./artifacts-cleanup.ts";
import { ANALYTICS_SCHEDULES } from "./analytics.ts";
import { HUB_RETENTION_PURGE_SCHEDULE } from "./maintenance/hub-retention.ts";
import { STARLIGHT_KARMA_RECAP_SCHEDULE } from "./maintenance/starlight-karma-recap.ts";
import { TRACKER_ATTACHMENT_SCHEDULE } from "./tracker-attachments.ts";
import { SEAWEEDFS_LIFECYCLE_SCHEDULE } from "./seaweedfs-lifecycle-schedule.ts";
import { PQ_KEY_EXCHANGE_PROBE_SCHEDULE } from "./pq-key-exchange-probe-schedule.ts";
import { SITE_HEALTH_AUDIT_SCHEDULE } from "./site-health-audit-schedule.ts";
import { LITTER_ROBOT_METRICS_SCHEDULE } from "./litter-robot-metrics-schedule.ts";
import { WEB_INSIGHTS_MONITOR_SCHEDULE } from "./web-insights/definition.ts";
import { TEMPORAL_FAILURE_WATCH_SCHEDULE } from "./temporal-failure-watch.ts";
import { DELIVERY_DISPATCH_SCHEDULE } from "./delivery.ts";
import { MEDIA_SCHEDULES } from "./media.ts";
import { MEDIA_PLAYBACK_SCHEDULE } from "./media-playback.ts";
import { MEDIA_QUALITY_GUIDE_SCHEDULE } from "./quality-guide/definition.ts";
import { MEDIA_PRESENTATION_SCHEDULE } from "./plex-presentation/definition.ts";
import { MEDIA_SUBTITLE_MAINTENANCE_SCHEDULES_V1 } from "./subtitle-maintenance/definition.ts";
import { CLIMATE_SCHEDULES } from "./climate-schedule-definitions.ts";

// Split out of register-schedules.ts (which sits at the repo's max-lines
// cap) — the declarative SCHEDULES array plus its supporting types/data, no
// registration logic. Import SCHEDULES from #schedules/schedule-definitions.ts
// directly (register-schedules.ts does not re-export it — custom-rules/no-re-exports).

// `catchupWindow` controls replay after the Temporal SERVER was down/unavailable
// across a scheduled time and then recovers (the "backfill" of missed runs). A
// normal worker restart/deploy does NOT drop runs — the server still creates the
// action on time and it queues until a worker is free. Three tiers, by intent:
//
//   * CATCHUP_TIGHT — time-of-day home automation (vacuum, good-morning). If the
//     server missed the slot by more than a few minutes, skip rather than fire
//     late; running the vacuum or a wake-up routine an hour late is worse than
//     not running. (Does not cover a long *worker* outage executing a late run;
//     that needs a staleness guard inside the workflow.)
//   * CATCHUP_RELAXED (default) — reports / maintenance / data jobs. The intent
//     is "ran this cycle," so running late after a server outage is acceptable.
//   * "1 minute" — Scout's prematch poll, whose game-start announcements are
//     worthless late; declared locally in scout-schedule-definitions.ts.
//
// Inferred string-literal types, NOT `: Duration`. `Duration` is
// `StringValue | number`, and under the old CI's per-package Node16 install the canary
// `ms` resolves with no usable `StringValue` (its `exports` map has no `types`
// condition, so TS falls through to `@types/ms`, which never exported StringValue),
// leaving `Duration` partly error-typed. Any value whose static type is `Duration`
// then trips @typescript-eslint/no-unsafe-assignment in CI (green locally, where a
// StringValue-bearing `ms` resolves). Keeping these as literals — and typing the
// catchupWindow field as the CatchupWindow union below rather than `Duration` —
// keeps every catchup value off the error-typed `Duration` path entirely.
export const CATCHUP_TIGHT = "5 minutes";
export const CATCHUP_RELAXED = "1 hour";

// The declared catchup tiers as a literal union (not `Duration`), so reading
// the optional schedule field in buildSchedulePolicies can never yield an
// error-typed value. Both literals are valid Temporal `Duration`s at the policies
// call site.
export const SCHEDULES: ScheduleDefinition[] = schedulesInNamespace("prod", [
  {
    id: "streambot-lol-playback",
    workflowType: "reconcileStreambotPlaybackWorkflow",
    args: [],
    timing: { kind: "interval", every: "1 minute" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "2 minutes",
    catchupWindow: "1 minute",
    initialPauseNote:
      "Awaiting Streambot scheduling listener, dedicated worker and credentials",
    memo: "Reconcile explicitly scheduled LoL series against live matches, listeners and playback ownership",
  },
  ...EARLY_SCHEDULES,
  ...SCOUT_SCHEDULES,
  ...MINECRAFT_SCHEDULES,
  ...STORM_FORUM_SCHEDULES,
  ...AGENT_CHAT_SCHEDULES,
  ...CI_SCHEDULES,
  ...OPS_CI_DASHBOARD_SCHEDULES,
  ...MEDIA_SCHEDULES,
  MEDIA_PLAYBACK_SCHEDULE,
  MEDIA_QUALITY_GUIDE_SCHEDULE,
  MEDIA_PRESENTATION_SCHEDULE,
  ...MEDIA_SUBTITLE_MAINTENANCE_SCHEDULES_V1,
  TRACKER_ATTACHMENT_SCHEDULE,
  HUB_RETENTION_PURGE_SCHEDULE,
  STARLIGHT_KARMA_RECAP_SCHEDULE,
  SEAWEEDFS_LIFECYCLE_SCHEDULE,
  PQ_KEY_EXCHANGE_PROBE_SCHEDULE,
  SITE_HEALTH_AUDIT_SCHEDULE,
  LITTER_ROBOT_METRICS_SCHEDULE,
  WEB_INSIGHTS_MONITOR_SCHEDULE,
  ARTIFACTS_CLEANUP_SCHEDULE,
  ...ANALYTICS_SCHEDULES,
  TEMPORAL_FAILURE_WATCH_SCHEDULE,
  DELIVERY_DISPATCH_SCHEDULE,
  {
    id: "ddns-sync",
    workflowType: "runDdnsSyncWorkflow",
    args: [],
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: CATCHUP_TIGHT,
    workflowExecutionTimeout: "5 minutes",
    memo: "Reconcile ddns.sjer.red (A/AAAA) and ipv4.ddns.sjer.red (A-only) against observed public IPv4/IPv6 every 5 minutes",
  },
  {
    id: "git-backup-daily",
    workflowType: "runGitBackupWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 2 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "7 hours",
    memo: "Daily bare Git mirror sync and zstd bundle + GitHub issues backup to SeaweedFS git-backups",
  },
  {
    id: "kometa-daily",
    workflowType: "runKometaWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "30 4 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 30-minute attempts plus exponential backoff and workflow overhead.
    workflowExecutionTimeout: "2 hours",
    memo: "Daily Kometa Plex metadata and collection synchronization",
  },
  {
    id: "scout-data-dragon-version-check",
    workflowType: "runScoutDataDragonVersionCheck",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 6 * * 0-5",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Must exceed updateDataDragon's full retry budget so the final attempt's
    // catch always records the outcome="failed" metric before the workflow is
    // terminated. Budget: 2 attempts × 90m startToClose + 5m retry gap + the
    // getState precheck ≈ 194m; a shorter timeout could terminate attempt 2
    // mid-run outside the catch, dropping the failure sample the alert needs.
    workflowExecutionTimeout: "4 hours",
    memo: "Check LoL Data Dragon version and update Scout assets when needed",
  },
  {
    id: "scout-data-dragon-weekly-refresh",
    workflowType: "runScoutDataDragonWeeklyRefresh",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 6 * * 6",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // See scout-data-dragon-version-check above: sized to exceed
    // updateDataDragon's full ~194m retry budget so a terminal failure is
    // always recorded before the workflow times out.
    workflowExecutionTimeout: "4 hours",
    memo: "Weekly Scout Data Dragon refresh even when version is unchanged",
  },
  {
    // Friday, 24h ahead of scout-data-dragon-weekly-refresh above. This
    // dress-rehearses the bot-clone pipeline that refresh depends on, so a
    // regression is found the day before the job that would hit it — the
    // 2026-06-20 to 07-11 breakage of exactly that job went unnoticed for
    // three weeks. It previously ran as the `check:rehearsal` turbo task in
    // the root verify graph, i.e. on every pull request, which is why verify
    // carried ~338s of uncacheable work for a once-a-week job.
    id: "schedule-rehearsal-weekly",
    workflowType: "runScheduleRehearsalWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 6 * * 5",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // The rehearsal performs a full root install plus a Data Dragon snapshot
    // refresh inside its scratch clone; 2 hours leaves room for a cold Bun
    // cache without letting a wedged run sit until the Saturday job fires.
    workflowExecutionTimeout: "2 hours",
    memo: "Weekly dress rehearsal of the scheduled bot-clone pipeline",
  },
  {
    id: "scout-lane-priors-weekly-refresh",
    workflowType: "runScoutLanePriorsWeeklyRefresh",
    args: [SCOUT_LANE_PRIOR_UPDATE_CONFIG],
    timing: {
      kind: "cron",
      expression: "0 7 * * 6",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "4 hours",
    memo: "Weekly Scout lane-prior refresh and evaluation",
  },
  {
    id: "scout-champion-meta-weekly-refresh",
    workflowType: "runScoutChampionMetaRefresh",
    args: [SCOUT_CHAMPION_META_REFRESH_CONFIG],
    // Tue 07:00 PT, after the Monday PR jobs and the Saturday data jobs.
    timing: {
      kind: "cron",
      expression: "0 7 * * 2",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "2 hours",
    memo: "Weekly Scout champion-meta snapshot refresh from the meta API, opens a PR on drift",
  },
  {
    id: "llm-catalog-refresh-weekly",
    workflowType: "runLlmCatalogRefresh",
    args: [],
    // 09:00 PT every Monday — staggered after scout-season-refresh (07:00)
    // so the weekly PR-opening jobs don't contend for the worker pod at once.
    timing: {
      kind: "cron",
      expression: "0 9 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "90 minutes",
    memo: "Weekly LLM catalog pricing cross-check and model version scan with separate PR proposals",
  },
  {
    id: "scout-season-refresh-weekly",
    workflowType: "runScoutSeasonRefreshWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 7 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Two 30-minute research attempts, their 5-minute backoff, and both
    // possible three-attempt report deliveries fit inside this bound.
    workflowExecutionTimeout: "90 minutes",
    memo: "Weekly LoL season-date drift check (Codex SDK Luna on OpenAI → PR if drifted)",
  },
  {
    id: "scout-showcase-refresh-weekly",
    workflowType: "runScoutShowcaseRefresh",
    args: [],
    // Mon 10:00 PT — continues the weekly PR-job stagger (07/08/09). A
    // NoSuchKey failure means a manifest-referenced S3 object vanished
    // despite the scout-image-gc showcase exemption — re-curate the manifest
    // with `scripts/discover-marketing-showcase.ts` rather than retrying.
    timing: {
      kind: "cron",
      expression: "0 10 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "60 minutes",
    memo: "Weekly marketing-showcase refresh — regenerates the committed showcase PNGs + asset index from scout-prod, opens a PR on drift (generatedAt-only churn suppressed)",
  },
  {
    id: "scout-queue-windows-daily",
    workflowType: "runScoutQueueWindowsWatch",
    args: [],
    // 06:45 PT — staggered after the 06:00 data-dragon version check. Scans
    // the scout-prod match lake (28-day lookback) for limited-queue window
    // drift; opens an auto-merging PR for window opens/reopens, a plain PR
    // for closes (a human confirms against patch notes), and emails
    // warnings-only runs. Steady state still sends a concise clear heartbeat.
    timing: {
      kind: "cron",
      expression: "45 6 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // The two 30-minute scan attempts plus 2-minute backoff consume 62 minutes.
    // Reserve the remaining time for a failed success-report delivery and the
    // catch-path failure report, each with three 2-minute attempts.
    workflowExecutionTimeout: "90 minutes",
    memo: "Daily LoL limited-queue window watcher — proposes queue-windows.json edits from scout-prod match volume; auto-merge on open/reopen, plain PR on close",
  },
  {
    id: "zfs-maintenance-weekly",
    workflowType: "runZfsMaintenanceWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 3 * * 0",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "30 minutes",
    memo: "Weekly ZFS pool scrub + autotrim (zfspv-pool-nvme, zfspv-pool-hdd)",
  },
  {
    id: "ci-uv-cache-prune-weekly",
    workflowType: "runUvCachePruneWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "15 3 * * 0",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 30-minute attempts plus exponential backoff and workflow overhead.
    workflowExecutionTimeout: "2 hours",
    memo: "Weekly uv cache prune on the CI node",
  },
  {
    id: "ci-trivy-db-refresh",
    workflowType: "runTrivyDbRefreshWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "30 */6 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 30-minute attempts plus exponential backoff and workflow overhead.
    workflowExecutionTimeout: "2 hours",
    memo: "Trivy vulnerability database refresh every six hours",
  },
  ...SECURITY_SCHEDULES,
  {
    id: "scout-image-gc-daily",
    workflowType: "runScoutImageGcWorkflow",
    args: [{ retentionDays: 30, dryRun: false }],
    // 04:00 PT — after the 03:00 ZFS maintenance window so the nightly
    // destructive jobs don't contend for the worker pod at once.
    timing: {
      kind: "cron",
      expression: "0 4 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // First run sweeps ~110k objects and deletes ~38k; steady-state runs finish
    // in <1m. This workflow-level cap must fit the activity's full retry budget,
    // not just one attempt: the retry policy allows 3 attempts at a 20m
    // startToCloseTimeout each (plus ~90s of backoff), so a 25m cap would let a
    // slow-but-failing first attempt consume the whole window and starve retries
    // 2 and 3. 65m genuinely accommodates 3 × 20m + backoff; SKIP overlap + the
    // daily cadence make the wider ceiling harmless (the next run is 24h out).
    workflowExecutionTimeout: "65 minutes",
    memo: "Daily GC of Scout images: delete .png/.svg older than 30d under games/ & prematch/ in scout-prod + scout-beta (SeaweedFS), keeping JSON.",
  },
  {
    id: "glitter-corpus-daily",
    workflowType: "runGlitterCorpusDaily",
    args: [],
    // 04:15 PT — after the maintenance window starts and before the other
    // data-refresh jobs. The dedicated queue enforces one Discord request at
    // a time regardless of other Temporal activity traffic.
    timing: {
      kind: "cron",
      expression: "15 4 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "6 hours",
    memo: "Daily Discord REST capture with seven-day overlap and a full historical refresh after six overlaps",
    initialPauseNote: "Awaiting operator approval of first complete snapshot",
    requiredEnvironment: [
      "GLITTER_DISCORD_TOKEN",
      "GLITTER_DISCORD_GUILD_ID",
      "GLITTER_DISCORD_GUILD_SLUG",
      ...GLITTER_CORPUS_STORAGE_ENV,
    ],
    requiredPresentEnvironment: ["GLITTER_DISCORD_DENYLIST_CHANNEL_IDS"],
  },
  {
    id: "glitter-context-refresh-weekly",
    workflowType: "runGlitterContextRefresh",
    args: [{ maxEstimatedCostUsd: 10 }],
    // Monday 11:00 PT, isolated from Discord capture and after other PR jobs.
    timing: {
      kind: "cron",
      expression: "0 11 * * 1",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // The activity allows two complete 7h attempts separated by a 2m
    // backoff. Keep the workflow deadline above that 14h2m retry envelope so
    // a late first-attempt failure does not strand the paid run.
    workflowExecutionTimeout: "15 hours",
    memo: "Weekly GPT-5.6 Luna extraction and synthesis of shared Glitter style cards plus evidence-backed relationship history from the verified corpus",
    initialPauseNote:
      "Awaiting credentialed dry-run against the first approved complete snapshot",
    requiredEnvironment: [
      "GLITTER_DISCORD_GUILD_ID",
      ...GLITTER_CORPUS_STORAGE_ENV,
      "OPENAI_API_KEY",
      "GITHUB_APP_ID",
      "GITHUB_APP_INSTALLATION_ID",
      "GITHUB_APP_PRIVATE_KEY",
    ],
  },
  {
    id: "velero-orphan-audit",
    workflowType: "runVeleroOrphanAuditWorkflow",
    args: [],
    // 03:30 PT — staggered after zfs-maintenance so the audit captures a
    // stable post-backup state.
    timing: {
      kind: "cron",
      expression: "30 3 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "15 minutes",
    memo: "Daily Velero orphan ZFS snapshot and ZFSBackup-CR detection — emits Prometheus metrics for both orphan pathologies.",
  },
  {
    // Keep the original ID so reconciliation preserves operator pause state.
    id: "vacuum-9am",
    workflowType: "runVacuumIfNotHome",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 8 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // verifyState worst case = 3m delay + 3×1m inter-attempt sleeps + slack
    workflowExecutionTimeout: "15 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Run vacuum if no one is home (8 AM)",
  },
  {
    id: "vacuum-12pm",
    workflowType: "runVacuumIfNotHome",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 11 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // verifyState worst case = 3m delay + 3×1m inter-attempt sleeps + slack
    workflowExecutionTimeout: "15 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Run vacuum if no one is home (11 AM)",
  },
  {
    id: "vacuum-5pm",
    workflowType: "runVacuumIfNotHome",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 16 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // verifyState worst case = 3m delay + 3×1m inter-attempt sleeps + slack
    workflowExecutionTimeout: "15 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Run vacuum if no one is home (4 PM)",
  },
  {
    // Floor preheat at 07:00, one hour before the 08:00 wake. 39 heating
    // sessions from 12 Oct–24 Nov 2026 reached 28°C within 60 minutes
    // (median 40). New runs hold 8 × 15m and turn off at 09:00; the 240
    // minute timeout still covers a replay of the previous 195-minute hold.
    id: "good-morning-weekday-preheat",
    workflowType: "goodMorningPreheat",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 7 * * 1-5",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "240 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Bathroom floor preheat (weekdays 7:00 AM)",
  },
  {
    id: "good-morning-weekday-wake",
    workflowType: "goodMorningWakeUp",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 8 * * 1-5",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // goodMorningWakeUp still runs its 60-minute heat window (MORNING_HEAT_DURATION)
    // as the fallback when the preheat run was skipped; needs > 60m + slack
    workflowExecutionTimeout: "75 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Good morning wake-up + bathroom heat (weekdays 8 AM)",
  },
  {
    id: "good-morning-weekday-up",
    workflowType: "goodMorningGetUp",
    args: [],
    timing: {
      kind: "cron",
      expression: "15 8 * * 1-5",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "30 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Good morning get-up (weekdays 8:15 AM)",
  },
  {
    // Weekend floor preheat uses the same 07:00 clock as weekdays.
    id: "good-morning-weekend-preheat",
    workflowType: "goodMorningPreheat",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 7 * * 0,6",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "240 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Bathroom floor preheat (weekends 7:00 AM)",
  },
  {
    id: "good-morning-weekend-wake",
    workflowType: "goodMorningWakeUp",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 8 * * 0,6",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // goodMorningWakeUp still runs its 60-minute heat window (MORNING_HEAT_DURATION)
    // as the fallback when the preheat run was skipped; needs > 60m + slack
    workflowExecutionTimeout: "75 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Good morning wake-up + bathroom heat (weekends 8 AM)",
  },
  {
    id: "good-morning-weekend-up",
    workflowType: "goodMorningGetUp",
    args: [],
    timing: {
      kind: "cron",
      expression: "15 8 * * 0,6",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "30 minutes",
    catchupWindow: CATCHUP_TIGHT,
    memo: "Good morning get-up (weekends 8:15 AM)",
  },
  ...CLIMATE_SCHEDULES,
]);
