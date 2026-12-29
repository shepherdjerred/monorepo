import {
  MergeActivitySchema,
  type ActivityRun,
} from "@shepherdjerred/ops-model/merge-activity.ts";
import {
  MergeStatusSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { MergeTrainStatusSchema } from "@shepherdjerred/ops-model/merge-train.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { systemClock } from "#shared/time";

const old = "a".repeat(40);
const newer = "b".repeat(40);
const last = "c".repeat(40);
const group = { batchId: "MB-121", prs: [2081, 2082, 2083] };
const single = { batchId: "MB-122", prs: [4812] };
const other = { batchId: "MB-124", prs: [5201] };
const path = (id: number) => woodpeckerPipelineLink(2850 + id).url;
type Entry = ActivityRun["members"][number];
type Clock = (minute: number) => string;
type ScenarioRun = [
  id: number,
  train: number,
  kind: ActivityRun["kind"],
  members: Entry[],
  from: number,
  to: number,
  baseSha: string,
  state?: ActivityRun["state"],
];

const schedule: ScenarioRun[] = [
  [1, 1, "checks", [group, single], 7, 18, old, "failed"],
  [2, 2, "checks", [group], 20, 37, old],
  [3, 3, "checks", [single], 20, 27, old, "failed"],
  [4, 4, "checks", [other], 28, 36, old],
  [5, 2, "merge", [group], 38, 39, newer],
  [6, 2, "main", [group], 39, 53, newer],
  [7, 4, "checks", [other], 40, 49, newer],
  [8, 4, "merge", [other], 49, 55, last],
  [9, 2, "publish", [group], 53, 56, newer],
  [10, 4, "main", [other], 55, 57, last],
  [11, 4, "publish", [other], 57, 58, last],
];

function trainIdentity(id: number, train: number) {
  return {
    trainId: "MT-" + String(train),
    parentTrainId: train === 2 || train === 3 ? "MT-1" : null,
    attempt: train === 4 && id > 4 ? 2 : 1,
  };
}

function scenarioRun(
  entry: ScenarioRun,
  minute: number,
  at: Clock,
): ActivityRun {
  const [id, train, kind, members, from, to, baseSha, state = "passed"] = entry;
  const active = to > minute;
  const running = id === 8 ? "waiting" : "running";
  const gated = active && id === 8;
  const failed = state === "failed" && !active;
  return {
    key: "run-" + String(id),
    ...trainIdentity(id, train),
    kind,
    members,
    baseSha,
    startedAt: at(from),
    endedAt: active ? null : at(to),
    state: active ? running : state,
    observed: kind === "merge",
    url: kind === "merge" ? null : path(id),
    previousBase: id === 4 && minute >= 39,
    reason: failed ? "Dependency tests failed." : null,
    ...(id === 1 && failed ? { isolated: single.batchId } : {}),
    ...(gated ? { blocker: "verification", workflows: ["Browser tests"] } : {}),
  };
}

function batchState(entry: Entry, stage: number) {
  if (entry === single && stage >= 2) return "needs-action";
  if (entry === other && stage < 2) return "queued";
  if (stage === 5) return "merged";
  if (entry === group && stage >= 3) return "landed";
  return "checking";
}

function trainNumber(entry: Entry, stage: number) {
  if (entry === other) return 4;
  if (stage === 0) return 1;
  return entry === group ? 2 : 3;
}

function batches(stage: number, at: Clock, now: string) {
  return [other, group, single].map((m) => {
    const state = batchState(m, stage);
    const failed = state === "needs-action";
    const done = state === "merged";
    const landed = state === "landed" || done;
    const number = trainNumber(m, stage);
    return MergeStatusSchema.parse({
      id: m.batchId,
      mode: m === group ? "atomic" : "single",
      state,
      attempt: 1,
      revision: stage + 1,
      terminal: done,
      needsAction: failed,
      members: m.prs.map((pr) => ({
        pr,
        headSha: pr.toString(16).repeat(14).slice(0, 40),
      })),
      queuePosition: state === "queued" ? 1 : null,
      prepared: null,
      githubRequestId: null,
      trainId:
        failed || state === "queued" ? undefined : "MT-" + String(number),
      reason: failed ? "Dependency tests failed again on this PR alone." : null,
      affectedPr: failed ? 4812 : undefined,
      commits: landed ? m.prs.map(() => (m === group ? newer : last)) : [],
      createdAt: at(m === other ? 12 : 1),
      updatedAt: now,
      landedAt: landed ? at(m === group ? 39 : 55) : undefined,
      mainPipeline: landed
        ? {
            status: done ? "success" : "pending",
            urls: [],
            duplicateCount: 0,
            reason: done
              ? "Delivery registered the build."
              : "Browser tests are running on main.",
          }
        : undefined,
    });
  });
}

function trainState(run: ActivityRun, first: MergeStatus) {
  if (run.state === "failed")
    return run.isolated === undefined ? "failed" : "bisected";
  if (run.state === "running") return "verifying";
  if (first.state === "checking")
    return first.id === group.batchId ? "landing" : "ready";
  return first.state;
}

function memberStatus(run: ActivityRun, batch: MergeStatus) {
  if (run.state === "failed")
    return run.isolated === undefined ? "needs_action" : "bisected";
  return batch.commits.length > 0 ? "landed" : "included";
}

// Six snapshots exercise grouping, isolation, landing, a new base, main's
// verification gate, and confirmed publication through the real Hub routes.
export function activityFixture(stage = 4) {
  const minute = [16, 26, 38, 43, 51, 58][stage];
  if (minute === undefined) throw new RangeError("Unknown activity stage");
  const start = systemClock.now().subtract({ minutes: minute });
  const at = (minutes: number) => start.add({ minutes }).toString();
  const runs = schedule
    .filter((entry) => entry[4] <= minute)
    .map((entry) => scenarioRun(entry, minute, at));
  const items = batches(stage, at, at(minute));
  const trains = runs
    .filter((r) => r.kind === "checks" && !r.previousBase)
    .map((r) => {
      const members = items.filter((b) =>
        r.members.some((m) => m.batchId === b.id),
      );
      const first = members[0];
      if (first === undefined) throw new Error("Missing train members");
      return MergeTrainStatusSchema.parse({
        id: r.trainId,
        attempt: r.attempt,
        revision: stage + 1,
        state: trainState(r, first),
        baseSha: r.baseSha,
        branchName: null,
        trainSha: null,
        parentTrainId: r.parentTrainId,
        members: members.map((b) => ({
          batchId: b.id,
          members: b.members,
          status: memberStatus(r, b),
          expectedTreeSha: null,
          githubRequestId: null,
          landedCommits: r.state === "passed" ? b.commits : [],
        })),
        pipelineUrl: r.url ?? undefined,
        reason: r.reason,
        terminal: r.state === "failed" || first.commits.length > 0,
        needsAction: false,
        createdAt: r.startedAt,
        updatedAt: at(minute),
      });
    });
  return MergeActivitySchema.parse({
    batches: { items },
    trains: { items: trains },
    runs,
    asOf: at(minute),
    maxParallelTrains: 2,
  });
}
