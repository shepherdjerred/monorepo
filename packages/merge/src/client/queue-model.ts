import type { GitHubFacet } from "@shepherdjerred/ops-model/facets/index.ts";
import type {
  MergeState,
  MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainMemberStatus,
  MergeTrainState,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";

export type ParseGithub = (value: unknown) => {
  data: GitHubFacet | null;
  stale: boolean;
};
type Pull = { title: string; branch?: string | undefined; authorLogin: string };
export type Pulls = ReadonlyMap<number, Pull>;

export type BatchOwnerInfo = {
  readonly byPr?: ReadonlyMap<number, BatchOwnerInfo>;
  readonly confidence?: "inferred" | "claimed" | "none";
  readonly kind: "active" | "blocked" | "unowned";
  readonly label: string;
  readonly agentKey?: string | undefined;
  readonly detail?: string | undefined;
};
export type BatchOwners = ReadonlyMap<string, BatchOwnerInfo>;
export type ReadBatchOwners = (
  batches: readonly MergeStatus[],
  pulls: Pulls,
  signal: AbortSignal,
) => Promise<BatchOwners | null>;

export function ownerChipSeverity(
  kind: BatchOwnerInfo["kind"],
  needsAction: boolean,
): "info" | "warning" | "error" {
  if (kind === "active") return "info";
  if (kind === "blocked") return "warning";
  return needsAction ? "error" : "warning";
}

export const queueKey = (scope: string) =>
  ["merge", "operator", scope] as const;
export const denied = {
  kind: "unavailable",
  error: "Only authorized Hub operators can view this queue.",
} as const;

export const labels: Record<MergeState, string> = {
  queued: "Queued",
  checking: "Checking",
  ready: "Ready",
  dispatching: "Merging",
  reconciling: "Verifying merge",
  unknown: "Unconfirmed",
  "needs-action": "Needs action",
  landed: "Merged · CI pending",
  merged: "Merged",
  cancelled: "Cancelled",
};

const activeGroupLabels: Partial<Record<MergeTrainState, string>> = {
  ready: "Waiting to merge",
  landing: "Merging",
  verifying: "Checking",
  unknown: "Unconfirmed",
  assembling: "Grouping",
};
type MainPipelineStatus = NonNullable<MergeStatus["mainPipeline"]>["status"];
const mergedMainLabels: Partial<Record<MainPipelineStatus, string>> = {
  success: "Published",
  superseded: "On main · superseded",
  "covered-by-later-main": "On main · covered",
};
const isMainProofCleared = (status: MainPipelineStatus | undefined) =>
  status !== undefined && mergedMainLabels[status] !== undefined;

export function statusText(batch: MergeStatus, train?: MergeTrainStatus) {
  if (train && batch.trainId === train.id) {
    const label = activeGroupLabels[train.state];
    if (label !== undefined) return label;
  }
  const mainLabel =
    batch.state === "merged" && batch.mainPipeline !== undefined
      ? mergedMainLabels[batch.mainPipeline.status]
      : undefined;
  if (mainLabel !== undefined) return mainLabel;
  return batch.state === "merged" && group(batch) === "attention"
    ? "Check main CI"
    : labels[batch.state];
}

export function group(batch: MergeStatus) {
  if (batch.needsAction) return "attention";
  if (batch.state === "landed") return "waiting";
  if (
    batch.state === "merged" &&
    !isMainProofCleared(batch.mainPipeline?.status)
  )
    return "attention";
  return batch.terminal ? "finished" : "waiting";
}

export const groups = {
  all: "All batches",
  attention: "Needs action",
  waiting: "In queue",
  finished: "Finished",
};
export type Group = keyof typeof groups;

type Phase = "checks" | "merge" | "main";
type PhaseStatus = "done" | "active" | "attention" | "pending" | "cancelled";

/** Cached PR metadata never advances a phase. A prepared tree alone cannot
 * prove that dispatch-time checks have passed. */
export function phaseStatus(batch: MergeStatus, phase: Phase): PhaseStatus {
  if (batch.state === "cancelled") return "cancelled";
  if (phase === "checks") {
    if (batch.state === "queued")
      return batch.reason === null ? "pending" : "active";
    if (batch.state === "checking") return "active";
    return batch.state === "needs-action" ? "attention" : "done";
  }
  if (phase === "merge") return landingPhase(batch.state);
  if (batch.state === "landed") return "active";
  if (batch.state !== "merged") return "pending";
  return isMainProofCleared(batch.mainPipeline?.status) ? "done" : "attention";
}

function landingPhase(state: MergeState): PhaseStatus {
  switch (state) {
    case "unknown":
      return "attention";
    case "dispatching":
    case "reconciling":
      return "active";
    case "landed":
    case "merged":
      return "done";
    case "cancelled":
      return "cancelled";
    case "needs-action":
    case "checking":
    case "queued":
    case "ready":
      return "pending";
  }
}

export function defaultBatch(items: readonly MergeStatus[]) {
  return (
    items.find((batch) =>
      ["dispatching", "reconciling", "unknown"].includes(batch.state),
    )?.id ??
    items[0]?.id ??
    null
  );
}

export function matches(
  batch: MergeStatus,
  pulls: Pulls,
  term: string,
  owner?: BatchOwnerInfo,
) {
  if (term.trim() === "") return true;
  const text = [
    batch.id,
    batch.trainId,
    batch.reason,
    batch.incidentId,
    batch.producer,
    batch.mode,
    statusText(batch),
    owner?.label,
    owner?.agentKey,
    ...batch.members.flatMap(({ pr, headSha }) => {
      const pull = pulls.get(pr);
      return [
        "#" + String(pr),
        headSha,
        pull?.title,
        pull?.branch,
        pull?.authorLogin,
      ];
    }),
  ]
    .join(" ")
    .toLowerCase();
  return term
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .every((word) => text.includes(word));
}

export function primaryPull(batch: MergeStatus) {
  const pr = batch.affectedPr ?? batch.members.at(-1)?.pr;
  if (pr === undefined)
    throw new Error("Merge requires at least one pull request");
  return pr;
}

export function duration(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60)
    return String(Math.floor(minutes / 60)) + "h " + String(minutes % 60) + "m";
  if (minutes > 0) return String(minutes) + "m " + String(seconds % 60) + "s";
  return String(seconds) + "s";
}

const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
export function timestamp(instant: string) {
  return timeFormat.format(Date.parse(instant));
}

type TrainTone = "ok" | "active" | "warn" | "bad" | "muted";

export function trainStateTone(state: MergeTrainState): TrainTone {
  if (state === "merged") return "ok";
  if (state === "failed" || state === "unknown") return "bad";
  if (state === "bisected") return "warn";
  if (state === "cancelled") return "muted";
  return "active";
}

export const memberStatusLabels: Record<MergeTrainMemberStatus, string> = {
  included: "Included",
  landed: "Landed",
  evicted_conflict: "Evicted (conflict)",
  bisected: "Bisected",
  aborted: "Aborted",
  needs_action: "Needs action",
};

export function memberStatusTone(status: MergeTrainMemberStatus): TrainTone {
  if (status === "landed") return "ok";
  if (status === "evicted_conflict" || status === "needs_action") return "bad";
  if (status === "bisected") return "warn";
  if (status === "aborted") return "muted";
  return "active";
}

export function pipelineNumberFromUrl(
  url: string | undefined,
): string | undefined {
  if (url === undefined) return undefined;
  return /\/pipeline\/(\d+)\/?$/u.exec(url)?.[1];
}

export function trainMemberStats(train: MergeTrainStatus) {
  const includedBatches = train.members.filter(
    (entry) =>
      entry.status === "included" ||
      entry.status === "landed" ||
      entry.status === "bisected",
  ).length;
  const evictedBatches = train.members.filter(
    (entry) => entry.status === "evicted_conflict",
  ).length;
  const prs = train.members.flatMap((entry) =>
    entry.members.map((member) => `#${String(member.pr)}`),
  );
  return {
    includedBatches,
    evictedBatches,
    totalBatches: train.members.length,
    prCount: prs.length,
    prsSummary: prs.join(", "),
  };
}

export function trainChildrenByParent(
  trains: readonly MergeTrainStatus[],
): ReadonlyMap<string, readonly MergeTrainStatus[]> {
  const byParent = new Map<string, MergeTrainStatus[]>();
  for (const train of trains) {
    if (train.parentTrainId === null) continue;
    const list = byParent.get(train.parentTrainId) ?? [];
    list.push(train);
    byParent.set(train.parentTrainId, list);
  }
  return byParent;
}

type TrainBatchGroup =
  | {
      readonly kind: "train";
      readonly trainId: string;
      readonly batches: readonly MergeStatus[];
    }
  | {
      readonly kind: "standalone";
      readonly batch: MergeStatus;
    };

/** Groups batches sharing a `trainId` while preserving first-seen queue order. */
export function groupBatchesByTrain(
  batches: readonly MergeStatus[],
): readonly TrainBatchGroup[] {
  const result: TrainBatchGroup[] = [];
  const trainBuckets = new Map<string, MergeStatus[]>();
  for (const batch of batches) {
    if (batch.trainId === undefined) {
      result.push({ kind: "standalone", batch });
      continue;
    }
    const existing = trainBuckets.get(batch.trainId);
    if (existing !== undefined) {
      existing.push(batch);
      continue;
    }
    const bucket: MergeStatus[] = [batch];
    trainBuckets.set(batch.trainId, bucket);
    result.push({ kind: "train", trainId: batch.trainId, batches: bucket });
  }
  return result;
}

export type ThroughputSummary = {
  readonly activeTrainCount: number;
  readonly activeTrainBatchDepth: number;
  readonly activeTrainPrDepth: number;
  readonly queuedBatchCount: number;
  readonly mergedPrsLast1h: number;
  readonly mergedPrsLast24h: number;
  readonly prsPerHour: number;
  readonly windowLabel: "1h" | "24h";
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function activeTrainDepth(activeTrains: readonly MergeTrainStatus[]) {
  let batchDepth = 0;
  let prDepth = 0;
  for (const train of activeTrains) {
    for (const member of train.members) {
      if (member.status === "evicted_conflict" || member.status === "aborted") {
        continue;
      }
      batchDepth += 1;
      prDepth += member.members.length;
    }
  }
  return { batchDepth, prDepth };
}

function recentMergedCounts(batches: readonly MergeStatus[], nowMs: number) {
  let mergedPrsLast1h = 0;
  let mergedPrsLast24h = 0;
  for (const batch of batches) {
    if (batch.state !== "merged" && batch.state !== "landed") continue;
    const atMs = Date.parse(batch.landedAt ?? batch.updatedAt);
    if (!Number.isFinite(atMs)) continue;
    const ageMs = nowMs - atMs;
    if (ageMs < -60_000 || ageMs > DAY_MS) continue;
    mergedPrsLast24h += batch.members.length;
    if (ageMs <= HOUR_MS) mergedPrsLast1h += batch.members.length;
  }
  return { mergedPrsLast1h, mergedPrsLast24h };
}

export function computeThroughputSummary(
  batches: readonly MergeStatus[],
  trains: readonly MergeTrainStatus[],
  nowMs: number,
): ThroughputSummary {
  const activeTrains = trains.filter((train) => !train.terminal);
  const { batchDepth, prDepth } = activeTrainDepth(activeTrains);
  const { mergedPrsLast1h, mergedPrsLast24h } = recentMergedCounts(
    batches,
    nowMs,
  );
  const queuedBatchCount = batches.filter((batch) => !batch.terminal).length;
  const windowLabel: "1h" | "24h" = mergedPrsLast1h > 0 ? "1h" : "24h";
  const prsPerHour =
    mergedPrsLast1h > 0
      ? mergedPrsLast1h
      : mergedPrsLast24h > 0
        ? Math.round((mergedPrsLast24h / 24) * 10) / 10
        : 0;

  return {
    activeTrainCount: activeTrains.length,
    activeTrainBatchDepth: batchDepth,
    activeTrainPrDepth: prDepth,
    queuedBatchCount,
    mergedPrsLast1h,
    mergedPrsLast24h,
    prsPerHour,
    windowLabel,
  };
}
