import type { GitHubFacet } from "@shepherdjerred/ops-model/facets/index.ts";
import type {
  MergeState,
  MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";

export type ParseGithub = (value: unknown) => {
  data: GitHubFacet | null;
  stale: boolean;
};
type Pull = { title: string; branch?: string | undefined; authorLogin: string };
export type Pulls = ReadonlyMap<number, Pull>;

export type BatchOwnerInfo = {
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

export function statusText(batch: MergeStatus) {
  return batch.state === "merged" && group(batch) === "attention"
    ? "Check main CI"
    : labels[batch.state];
}

export function group(batch: MergeStatus) {
  if (batch.needsAction) return "attention";
  if (batch.state === "landed") return "waiting";
  if (
    batch.state === "merged" &&
    batch.mainPipeline?.status !== "success" &&
    batch.mainPipeline?.status !== "superseded"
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
  return batch.mainPipeline?.status === "success" ||
    batch.mainPipeline?.status === "superseded"
    ? "done"
    : "attention";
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
