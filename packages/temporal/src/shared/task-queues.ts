import { z } from "zod";

export const TASK_QUEUES = {
  STREAMBOT: "streambot",
  /** Human-approved Support comments, isolated with their dedicated GitHub App. */
  SUPPORT_GITHUB: "support-github",
  /** The Storm promotion agents and guarded publishing tools. */
  PROMOTION: "storm-promotion",
  /** Quick status/pause/dispatch work stays available while a browser agent runs. */
  PROMOTION_CONTROL: "storm-promotion-control",
  /** Every new central Workflow execution starts on this deterministic queue. */
  WORKFLOWS: "monorepo-workflows",
  /** Delivery orchestration is owned by its independently released control plane. */
  DELIVERY_WORKFLOWS: "delivery-workflows",
  /** Delivery external effects, isolated from build and infrastructure workers. */
  DELIVERY: "delivery",
  /** Provider (OpenTofu) and control-plane effects with separate namespace/credential authority. */
  DELIVERY_PLATFORM: "delivery-platform",
  MEDIA_NETWORK: "media-network",
  MEDIA_FILES: "media-files",
  /** Latency-sensitive Home Assistant workflows and activities. */
  HOME: "home",
  /** Shared report delivery, freshness, and failure-notification work. */
  REPORTS: "reports",
  /** Privileged homelab inspection and operator automation. */
  INFRA: "infra",
  /** Bounded Ops source reads, isolated from long infra automation. */
  OPS: "ops",
  /**
   * The Storm pod exec work (plots, recording archive), isolated from
   * latency-sensitive infra audits. The legacy name is the live queue name.
   */
  MINING_RESET: "mining-reset",
  /** Forum activities run beside their own PHP files and database credentials. */
  STORM_FORUM_BETA: "storm-forum-beta",
  STORM_FORUM_PROD: "storm-forum-prod",
  /** Repository refreshes, CI analysis, and GitHub event automation. */
  REPO_AUTOMATION: "repo-automation",
  /** Serialize PR checks independently of repository scans and backups. */
  PR_CONFLICTS: "pr-merge-conflicts",
  /** Dedicated GitHub App installation, isolated from repository agents. */
  MERGE: "merge",
  /** Prepare dependency patches in an isolated Codex worker. */
  RENOVATE_PROPOSAL: "renovate-proposal",
  /** Coordinate credentialless native dependency verification Jobs. */
  RENOVATE_VERIFICATION: "renovate-verification",
  /** Weighted round-robin PR code-review inspection, triggering, and status checks. */
  CODE_REVIEW: "monorepo-code-review",
  /** Scout refresh and competition workflows. */
  SCOUT: "scout",
  /** Serial direct subprocess maintenance against the CI cache PVCs. */
  MAINTENANCE: "maintenance",
  /** Official provider usage and cost reconciliation with isolated credentials. */
  BILLING: "billing",
  /** Isolated Monarch Money daily data export to SeaweedFS S3. */
  MONARCH: "monarch",
  /** Personal finance pipeline activities (connector sync, mailbox ingest, enrichment, health). */
  FINANCE: "finance",
  /** etcd snapshots, isolated with the only Talos backup credential. */
  ETCD_BACKUP: "etcd-backup",
  /** Scheduled chat waiters, isolated from unrelated repository automation. */
  AGENT_CHAT_DISPATCH: "agent-chat-dispatch",
  /** Run-pinned chat updates; separate from dispatchers awaiting their receipts. */
  AGENT_CHAT_RECEIPTS: "agent-chat-receipts",
  /** Durable Discord command execution and bot-token message delivery. */
  AGENT_CHAT_INGRESS: "agent-chat-ingress",
  /** Latency-sensitive Discord delivery, isolated from long command waits. */
  AGENT_CHAT_DELIVERY: "agent-chat-delivery",
  /** Signed Photon chat preparation and single-attempt response delivery. */
  AGENT_CHAT_PHOTON: "agent-chat-photon",
  /** Scout beta activity worker, co-located with its database and Discord bot. */
  SCOUT_BETA: "scout-beta",
  /** Scout production activity worker, co-located with its database and Discord bot. */
  SCOUT_PROD: "scout-prod",
  /**
   * Delayed and recurring report-only agent tasks. Kept separate so
   * long-running Claude/Codex SDK sessions do not block HA/event cron work.
   */
  AGENT_TASK: "agent-task",
  /**
   * Rate-limited multi-guild Discord archive capture. One activity at a time is a safety
   * invariant for multi-year backfills and steady-state overlap.
   */
  DISCORD_ARCHIVE: "discord-archive",
  /**
   * Weekly GPT-5.6 Sol context generation is isolated from the latency-sensitive
   * Discord capture queue. One run at a time bounds clone, model, and disk use.
   */
  GLITTER_CONTEXT: "glitter-context",
} as const;

export type TaskQueue = (typeof TASK_QUEUES)[keyof typeof TASK_QUEUES];

export const TaskQueueSchema = z.enum([
  TASK_QUEUES.STREAMBOT,
  TASK_QUEUES.SUPPORT_GITHUB,
  TASK_QUEUES.PROMOTION,
  TASK_QUEUES.PROMOTION_CONTROL,
  TASK_QUEUES.WORKFLOWS,
  TASK_QUEUES.DELIVERY_WORKFLOWS,
  TASK_QUEUES.DELIVERY,
  TASK_QUEUES.DELIVERY_PLATFORM,
  TASK_QUEUES.MEDIA_NETWORK,
  TASK_QUEUES.MEDIA_FILES,
  TASK_QUEUES.HOME,
  TASK_QUEUES.REPORTS,
  TASK_QUEUES.INFRA,
  TASK_QUEUES.OPS,
  TASK_QUEUES.MINING_RESET,
  TASK_QUEUES.STORM_FORUM_BETA,
  TASK_QUEUES.STORM_FORUM_PROD,
  TASK_QUEUES.REPO_AUTOMATION,
  TASK_QUEUES.PR_CONFLICTS,
  TASK_QUEUES.MERGE,
  TASK_QUEUES.RENOVATE_PROPOSAL,
  TASK_QUEUES.RENOVATE_VERIFICATION,
  TASK_QUEUES.CODE_REVIEW,
  TASK_QUEUES.SCOUT,
  TASK_QUEUES.MAINTENANCE,
  TASK_QUEUES.BILLING,
  TASK_QUEUES.MONARCH,
  TASK_QUEUES.FINANCE,
  TASK_QUEUES.ETCD_BACKUP,
  TASK_QUEUES.AGENT_CHAT_DISPATCH,
  TASK_QUEUES.AGENT_CHAT_RECEIPTS,
  TASK_QUEUES.AGENT_CHAT_INGRESS,
  TASK_QUEUES.AGENT_CHAT_DELIVERY,
  TASK_QUEUES.AGENT_CHAT_PHOTON,
  TASK_QUEUES.SCOUT_BETA,
  TASK_QUEUES.SCOUT_PROD,
  TASK_QUEUES.AGENT_TASK,
  TASK_QUEUES.DISCORD_ARCHIVE,
  TASK_QUEUES.GLITTER_CONTEXT,
]);
export const WORKFLOW_TASK_QUEUES = [TASK_QUEUES.WORKFLOWS] as const;
