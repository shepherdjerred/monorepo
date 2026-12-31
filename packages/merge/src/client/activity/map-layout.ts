import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { ActivityRun } from "@shepherdjerred/ops-model/merge-activity.ts";
import type { MergeTrainState } from "@shepherdjerred/ops-model/merge-train.ts";
import { groupBatchesByTrain, phaseStatus } from "#src/client/queue-model.ts";
import type { VisualProps } from "./visual-model.ts";

export type MapEntry = { batch: MergeStatus; pr: number; position: number };

// Keep the group holding main and the next merge visible on the first page.
// Preserve queue order within each phase.
export function activityRows(
  items: MergeStatus[],
  trains: VisualProps["trains"],
) {
  const states = new Map(trains.map((t) => [t.id, t.state]));
  const priority = (batch: MergeStatus) => {
    const state =
      batch.trainId === undefined
        ? batch.state
        : (states.get(batch.trainId) ?? batch.state);
    if (["unknown", "reconciling", "dispatching", "landing"].includes(state))
      return 0;
    if (state === "ready") return 1;
    if (["checking", "verifying", "assembling", "coalescing"].includes(state))
      return 2;
    if (state === "landed") return 3;
    if (batch.terminal) return 6;
    return batch.needsAction ? 5 : 4;
  };
  return items.toSorted((a, b) => priority(a) - priority(b));
}

function mapGroups(rows: MergeStatus[]) {
  return groupBatchesByTrain(rows).map((group) => {
    const members = group.kind === "train" ? group.batches : [group.batch];
    const entries = members.flatMap((batch) =>
      batch.members.map(({ pr }, i) => ({ batch, pr, position: i + 1 })),
    );
    return {
      id: group.kind === "train" ? group.trainId : group.batch.id,
      entries,
    };
  });
}

const groupLimit = 3;
const previewLimit = 3;
export function mapLayout(
  rows: MergeStatus[],
  selected: string,
  pr: number,
  expanded: ReadonlySet<string>,
) {
  const groups = mapGroups(rows);
  const index = groups.findIndex((g) =>
    g.entries.some((e) => e.batch.id === selected),
  );
  const offset = Math.floor(Math.max(0, index) / groupLimit) * groupLimit;
  let height = 0;
  const lanes = groups
    .slice(offset, offset + groupLimit)
    .map(({ id, entries }) => {
      const current = entries.find(
        (entry) => entry.batch.id === selected && entry.pr === pr,
      );
      const overflow = entries.length > previewLimit;
      const open = overflow && expanded.has(id);
      const visible = open ? entries : entries.slice(0, previewLimit);
      if (!open && current !== undefined && !visible.includes(current))
        visible.splice(-1, 1, current);
      const center = height;
      const size = Math.max(132, visible.length * 52 + (overflow ? 36 : 0) + 8);
      height += size;
      return {
        id,
        entries,
        visible,
        current,
        overflow,
        open,
        size,
        y: center + size / 2,
      };
    });
  return {
    lanes,
    height: Math.max(height, 228),
    offset,
    total: groups.length,
    previous: groups[offset - groupLimit]?.entries[0]?.batch,
    next: groups[offset + groupLimit]?.entries[0]?.batch,
  };
}
export type MapLane = ReturnType<typeof mapLayout>["lanes"][number];

const trainPhases: Record<MergeTrainState, ReturnType<typeof phaseStatus>> = {
  coalescing: "pending",
  assembling: "active",
  verifying: "active",
  landing: "done",
  reconciling: "done",
  landed: "done",
  merged: "done",
  ready: "done",
  failed: "attention",
  bisected: "attention",
  unknown: "attention",
  cancelled: "cancelled",
};

export function checkPhase(
  batch: MergeStatus,
  state: MergeTrainState | undefined,
) {
  if (state === undefined || batch.needsAction || batch.terminal)
    return phaseStatus(batch, "checks");
  return trainPhases[state];
}

const blockers = {
  main: "main",
  pipeline: "main pipeline",
  verification: "main checks",
  publication: "publication",
};

// Failed members lose their live train assignment. Keep the last check that
// actually included this batch without attaching it to a newly queued retry.
function checkRun(runs: ActivityRun[], batch: MergeStatus, attempt: number) {
  const candidates = runs.filter(
    (run) =>
      run.kind === "checks" && run.members.some((m) => m.batchId === batch.id),
  );
  if (batch.trainId === undefined && batch.state === "needs-action")
    return candidates.toSorted(
      (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt),
    )[0];
  return candidates.find(
    (run) => run.attempt === attempt && run.trainId === (batch.trainId ?? null),
  );
}

function checkSource(
  train: VisualProps["trains"][number] | undefined,
  current: ActivityRun | undefined,
  batch: MergeStatus,
) {
  return {
    origin: train?.parentTrainId ?? current?.parentTrainId,
    base: train?.baseSha ?? batch.prepared?.baseSha ?? current?.baseSha,
    pipeline: current?.url ?? train?.pipelineUrl ?? batch.pipelineUrl,
  };
}

export function checkDetails(view: VisualProps, batch: MergeStatus) {
  const train = view.trains.find((item) => item.id === batch.trainId);
  const attempt = train?.attempt ?? batch.attempt;
  const current = checkRun(view.runs, batch, attempt);
  return {
    train,
    attempt: current?.attempt ?? attempt,
    current,
    phase: checkPhase(batch, train?.state),
    ...checkSource(train, current, batch),
  };
}

function heldMerge(runs: ActivityRun[]) {
  return runs
    .filter(
      (run) =>
        run.kind === "merge" &&
        run.state === "waiting" &&
        run.blocker !== undefined,
    )
    .toSorted((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
}

function mainRun(runs: ActivityRun[], waiting: ActivityRun) {
  const pending = runs.filter(
    (run) => run.kind === "main" && run.state === "running",
  );
  if (waiting.url !== null)
    return pending.find((run) => run.url === waiting.url);
  // Older events may omit the pipeline. Only associate the group if unambiguous.
  if (pending.length === 1) return pending[0];
  return pending.find(
    (run) => waiting.baseSha !== null && run.baseSha === waiting.baseSha,
  );
}

export function afterMerge(view: VisualProps, batch: MergeStatus) {
  const runs = view.allRuns ?? view.runs;
  const waiting = heldMerge(runs);
  const main = waiting === undefined ? undefined : mainRun(runs, waiting);
  const onMain = phaseStatus(batch, "merge") === "done";
  if (
    waiting?.blocker !== "verification" ||
    (onMain &&
      main?.members.some((member) => member.batchId === batch.id) !== true)
  )
    return {
      ...mainEvidence(batch),
      heading: "Main checks",
      subject: "#" + String(view.pr),
      active: onMain,
    };
  return runningChecks(waiting, main);
}

function runningChecks(waiting: ActivityRun, main: ActivityRun | undefined) {
  const count = main?.members.reduce((sum, m) => sum + m.prs.length, 0) ?? 0;
  const name = waiting.workflows?.join(", ");
  return {
    heading:
      count === 0
        ? "Main checks"
        : String(count) + (count === 1 ? " PR on main" : " PRs on main"),
    subject: main?.trainId ?? "main",
    checks:
      name !== undefined && name !== "" ? name + " running" : "Checks running",
    publish: "After checks pass",
    tone: "info",
    active: true,
  };
}

type GateView = Pick<
  VisualProps,
  "trains" | "rows" | "allRows" | "runs" | "allRuns"
>;

function activeMerge(view: GateView) {
  const train = view.trains.find(
    (t) => t.state === "landing" || t.state === "reconciling",
  );
  if (train)
    return {
      label: train.state === "landing" ? "Merging" : "Verifying merge",
      detail: train.id,
    };
  const occupied = (view.allRows ?? view.rows).find(
    (row) => row.state === "dispatching" || row.state === "reconciling",
  );
  if (occupied)
    return {
      label: occupied.state === "dispatching" ? "Merging" : "Verifying merge",
      detail: occupied.id,
    };
  const unknown = (view.allRows ?? view.rows).find(
    (row) => row.state === "unknown",
  );
  return unknown && { label: "Unconfirmed", detail: unknown.id };
}

export function gateStatus(view: GateView, batch: MergeStatus) {
  const active = activeMerge(view);
  if (active) return active;
  const held = heldMerge(view.allRuns ?? view.runs);
  if (held?.blocker !== undefined)
    return { label: "On hold", detail: "Waiting on " + blockers[held.blocker] };
  if (phaseStatus(batch, "merge") === "done")
    return { label: "On main", detail: batch.id };
  const ready = view.trains.find((t) => t.state === "ready");
  if (ready || batch.state === "ready")
    return { label: "Ready", detail: ready?.id ?? batch.id };
  return { label: "Waiting", detail: "For checks" };
}

export function mainEvidence(batch: MergeStatus) {
  const onMain = batch.state === "merged" || batch.state === "landed";
  if (!onMain)
    return {
      checks: "After merge",
      publish: "After main checks",
      tone: "unknown",
    };
  switch (batch.mainPipeline?.status) {
    case "success":
      return { checks: "Passed", publish: "Published", tone: "ok" };
    case "failed":
      return { checks: "Failed", publish: "Unconfirmed", tone: "error" };
    case "ambiguous":
    case "missing":
      return { checks: "Unconfirmed", publish: "Unconfirmed", tone: "warning" };
    case "superseded":
      return { checks: "Superseded", publish: "Unconfirmed", tone: "unknown" };
    case "covered-by-later-main":
      return { checks: "Covered", publish: "Covered", tone: "ok" };
    case "pending":
      return { checks: "Pending", publish: "Pending", tone: "info" };
    case undefined:
      return {
        checks: batch.state === "landed" ? "Pending" : "Awaiting report",
        publish: "Unconfirmed",
        tone: "unknown",
      };
  }
}
