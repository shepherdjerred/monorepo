import {
  agentActivities,
  agentChatDispatchWorkerActivities,
  agentChatReceiptWorkerActivities,
  codeReviewWorkerActivities,
  agentChatDeliveryActivities,
  agentChatIngressActivities,
  photonAgentChatActivities,
  glitterContextWorkerActivities,
  discordArchiveWorkerActivities,
  homeActivities,
  infraActivities,
  opsWorkerActivities,
  stormWorkerActivities,
  repoActivities,
  reportActivities,
  scoutActivities,
  maintenanceWorkerActivities,
  billingActivities,
  monarchWorkerActivities,
  financeWorkerActivities,
} from "./activities/index.ts";
import { TASK_QUEUES, type TaskQueue } from "./shared/task-queues.ts";
import {
  WORKFLOW_WORKER_DEFINITIONS,
  type WorkflowWorkerDefinition,
} from "./shared/infra/workflow-worker-definitions.ts";
import {
  reconcileStreambotPlayback,
  refreshStreambotSportsListings,
} from "./activities/streambot.ts";
import type { WorkerRole } from "./shared/infra/worker-role.ts";
import { deliveryActivities } from "./activities/delivery/index.ts";
import { platformDeliveryActivities } from "./activities/delivery/platform/index.ts";
import {
  mediaNetworkWorkerActivities,
  mediaFileWorkerActivities,
} from "./activities/media.ts";
import { capacityFileActivities } from "./activities/media/capacity.ts";
import {
  libraryScanFileActivities,
  libraryScanNetworkActivities,
} from "./activities/media/library-scan.ts";
import {
  linkCheckFileActivities,
  linkCheckNetworkActivities,
} from "./activities/media/link-check.ts";
import { legacyHandoverActivities } from "./activities/media/legacy-handover.ts";
import { plexEventNetworkActivities } from "./activities/media/plex-events.ts";
import {
  promotionAgentActivities,
  promotionControlActivities,
} from "./activities/promotion/index.ts";
import {
  stormNewsAgentActivities,
  stormNewsControlActivities,
} from "./activities/promotion/news/index.ts";
import { checkPrMergeConflictsActivities } from "#activities/maintenance/check-pr-merge-conflicts.ts";
import { renovateProposalActivities } from "#activities/renovate/proposal.ts";
import { mergeActivities } from "#activities/ci/merge.ts";
import { etcdSnapshotActivities } from "#activities/infra/etcd-snapshot/activity.ts";
import { renovateVerificationActivities } from "#activities/renovate/native-verification/activity.ts";
import { deliverSupportGitHubReply } from "#activities/support/github-delivery.ts";

export type QueueWorkerRole =
  | "streambot"
  | "support-github"
  | "agent"
  | "control"
  | "delivery"
  | "delivery-platform"
  | "delivery-workflows"
  | "billing"
  | "etcd-backup"
  | "glitter-context"
  | "discord-archive"
  | "home"
  | "infra"
  | "maintenance"
  | "media-network"
  | "media-files"
  | "monarch"
  | "finance"
  | "repo"
  | "merge"
  | "renovate-proposal"
  | "reports"
  | "promotion"
  | "scout"
  | "workflows";

type ActivityWorkerDefinition = {
  kind: "activity";
  role: Exclude<QueueWorkerRole, "workflows" | "delivery-workflows">;
  taskQueue: TaskQueue;
  activities: object;
  maxConcurrentActivityTaskExecutions?: number;
};

export type QueueWorkerDefinition =
  | ActivityWorkerDefinition
  | WorkflowWorkerDefinition;

const ACTIVITY_WORKER_DEFINITIONS: readonly ActivityWorkerDefinition[] = [
  {
    kind: "activity",
    role: "streambot",
    taskQueue: TASK_QUEUES.STREAMBOT,
    activities: { reconcileStreambotPlayback, refreshStreambotSportsListings },
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "support-github",
    taskQueue: TASK_QUEUES.SUPPORT_GITHUB,
    activities: { deliverSupportGitHubReply },
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "promotion",
    taskQueue: TASK_QUEUES.PROMOTION,
    activities: { ...promotionAgentActivities, ...stormNewsAgentActivities },
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "promotion",
    taskQueue: TASK_QUEUES.PROMOTION_CONTROL,
    activities: {
      ...promotionControlActivities,
      ...stormNewsControlActivities,
    },
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "delivery-platform",
    taskQueue: TASK_QUEUES.DELIVERY_PLATFORM,
    activities: platformDeliveryActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "delivery",
    taskQueue: TASK_QUEUES.DELIVERY,
    activities: deliveryActivities,
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "media-network",
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      ...mediaNetworkWorkerActivities,
      ...plexEventNetworkActivities,
      ...libraryScanNetworkActivities,
      ...legacyHandoverActivities,
      ...linkCheckNetworkActivities,
    },
    maxConcurrentActivityTaskExecutions: 8,
  },
  {
    kind: "activity",
    role: "media-files",
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    activities: {
      ...mediaFileWorkerActivities,
      ...capacityFileActivities,
      ...libraryScanFileActivities,
      ...linkCheckFileActivities,
    },
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "control",
    taskQueue: TASK_QUEUES.AGENT_CHAT_INGRESS,
    activities: agentChatIngressActivities,
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "control",
    taskQueue: TASK_QUEUES.AGENT_CHAT_DELIVERY,
    activities: agentChatDeliveryActivities,
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "control",
    taskQueue: TASK_QUEUES.AGENT_CHAT_PHOTON,
    activities: photonAgentChatActivities,
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "billing",
    taskQueue: TASK_QUEUES.BILLING,
    activities: billingActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "monarch",
    taskQueue: TASK_QUEUES.MONARCH,
    activities: monarchWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "finance",
    taskQueue: TASK_QUEUES.FINANCE,
    activities: financeWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "etcd-backup",
    taskQueue: TASK_QUEUES.ETCD_BACKUP,
    activities: etcdSnapshotActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "home",
    taskQueue: TASK_QUEUES.HOME,
    activities: homeActivities,
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "reports",
    taskQueue: TASK_QUEUES.REPORTS,
    activities: reportActivities,
    maxConcurrentActivityTaskExecutions: 4,
  },
  {
    kind: "activity",
    role: "infra",
    taskQueue: TASK_QUEUES.INFRA,
    activities: infraActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "infra",
    taskQueue: TASK_QUEUES.OPS,
    activities: opsWorkerActivities,
    maxConcurrentActivityTaskExecutions: 16,
  },
  {
    kind: "activity",
    role: "infra",
    taskQueue: TASK_QUEUES.MINING_RESET,
    activities: stormWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "repo",
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities: repoActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "merge",
    taskQueue: TASK_QUEUES.MERGE,
    activities: mergeActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "renovate-proposal",
    taskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
    activities: renovateProposalActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "infra",
    taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
    activities: renovateVerificationActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "repo",
    taskQueue: TASK_QUEUES.PR_CONFLICTS,
    // Old histories can still dispatch this Activity on repo-automation.
    activities: checkPrMergeConflictsActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "repo",
    taskQueue: TASK_QUEUES.CODE_REVIEW,
    activities: codeReviewWorkerActivities,
    maxConcurrentActivityTaskExecutions: 8,
  },
  {
    kind: "activity",
    role: "repo",
    taskQueue: TASK_QUEUES.AGENT_CHAT_DISPATCH,
    activities: agentChatDispatchWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "repo",
    taskQueue: TASK_QUEUES.AGENT_CHAT_RECEIPTS,
    activities: agentChatReceiptWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "scout",
    taskQueue: TASK_QUEUES.SCOUT,
    activities: scoutActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "agent",
    taskQueue: TASK_QUEUES.AGENT_TASK,
    activities: agentActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "discord-archive",
    taskQueue: TASK_QUEUES.DISCORD_ARCHIVE,
    activities: discordArchiveWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "glitter-context",
    taskQueue: TASK_QUEUES.GLITTER_CONTEXT,
    activities: glitterContextWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
  {
    kind: "activity",
    role: "maintenance",
    taskQueue: TASK_QUEUES.MAINTENANCE,
    activities: maintenanceWorkerActivities,
    maxConcurrentActivityTaskExecutions: 1,
  },
];

export const QUEUE_WORKER_DEFINITIONS: readonly QueueWorkerDefinition[] = [
  ...ACTIVITY_WORKER_DEFINITIONS,
  ...WORKFLOW_WORKER_DEFINITIONS,
];

/*
 * Each process role selects either effectful Activity Workers or the shared
 * deterministic Workflow Workers. The local `all` role still composes both.
 */
function roleOwnsDefinition(
  role: WorkerRole,
  definition: QueueWorkerDefinition,
): boolean {
  if (role === "all") {
    return true;
  }
  if (definition.kind === "workflow") {
    return role === definition.role;
  }
  if (role === "glitter") {
    return (
      definition.role === "discord-archive" ||
      definition.role === "glitter-context"
    );
  }
  if (role === "monarch") {
    return definition.role === "monarch" || definition.role === "finance";
  }
  return role === definition.role;
}

export type WorkerRoleContract = {
  workers: readonly QueueWorkerDefinition[];
  runsGateway: boolean;
  validatesScheduleEnvironmentLocally: boolean;
  runsEventBridge: boolean;
  restoresDiscordArchiveMetrics: boolean;
};

export function getWorkerRoleContract(role: WorkerRole): WorkerRoleContract {
  return {
    workers: QUEUE_WORKER_DEFINITIONS.filter((definition) =>
      roleOwnsDefinition(role, definition),
    ),
    runsGateway: role === "all" || role === "control",
    validatesScheduleEnvironmentLocally: role === "all",
    runsEventBridge: role === "all" || role === "home",
    restoresDiscordArchiveMetrics:
      role === "all" || role === "glitter" || role === "discord-archive",
  };
}
