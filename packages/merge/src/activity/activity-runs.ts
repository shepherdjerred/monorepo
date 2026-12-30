import type { ActivityRun } from "@shepherdjerred/ops-model/merge-activity.ts";
import type {
  MergeStatus,
  MergeMainPipeline,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainStatus,
  MergeTrainEvidence,
} from "@shepherdjerred/ops-model/merge-train.ts";

type Event<T> = {
  snapshot: T;
  event: string;
  at: string;
  evidence?: MergeTrainEvidence | null;
};
type TrainEvent = Event<MergeTrainStatus>;
type BatchEvent = Event<MergeStatus>;

function timed(run: ActivityRun, ci: MergeStatus["ci"]) {
  return ci
    ? {
        ...run,
        startedAt: ci.startedAt,
        endedAt: ci.finishedAt,
        observed: false,
      }
    : run;
}
type MeasuredWorkflow = NonNullable<
  MergeTrainEvidence["mainWorkflows"]
>[number];
function publication(
  main: ActivityRun,
  at: string,
  publish: MeasuredWorkflow | undefined,
): ActivityRun {
  const state =
    main.state === "passed"
      ? "passed"
      : publish?.state === "failure"
        ? "failed"
        : "unknown";
  return {
    ...main,
    key: main.key + "-publish",
    kind: "publish",
    state,
    observed:
      publish?.startedAt === undefined || publish.finishedAt === undefined,
    startedAt: publish?.startedAt ?? at,
    endedAt: publish?.finishedAt ?? at,
  };
}
const outcomes = {
  success: "passed",
  pending: "running",
  failed: "failed",
  superseded: "superseded",
  "covered-by-later-main": "superseded",
  ambiguous: "unknown",
  missing: "unknown",
} as const;
function mainRuns(
  merge: ActivityRun,
  proof: MergeMainPipeline | undefined,
  at: string,
  evidence?: MergeTrainEvidence | null,
): ActivityRun[] {
  if (merge.endedAt === null || merge.state !== "passed") return [];
  const status = proof?.status ?? "pending";
  const success = status === "success";
  const state = outcomes[status];
  const main: ActivityRun = {
    ...merge,
    key: merge.key + "-main",
    kind: "main",
    startedAt: merge.endedAt,
    endedAt: status === "pending" ? null : at,
    state,
    url: proof?.url ?? proof?.urls[0] ?? null,
    reason: proof?.reason ?? null,
  };
  return measuredWorkflows(main, at, success, evidence);
}
function measuredWorkflows(
  main: ActivityRun,
  at: string,
  success: boolean,
  evidence?: MergeTrainEvidence | null,
): ActivityRun[] {
  const publish = evidence?.mainWorkflows?.find(
    (w) => w.name === "delivery-publish",
  );
  const verify = evidence?.mainWorkflows?.find((w) => w.name === "verify");
  const result = [
    success &&
    verify?.startedAt !== undefined &&
    verify.finishedAt !== undefined
      ? timed(main, {
          startedAt: verify.startedAt,
          finishedAt: verify.finishedAt,
        })
      : main,
  ];
  // When registration is proven without a measured window, use a point.
  if (success || publish?.startedAt !== undefined)
    result.push(publication(main, at, publish));
  return result;
}
function checkState(
  pass: TrainEvent | undefined,
  failure: TrainEvent | undefined,
  next: TrainEvent | undefined,
  final: MergeTrainStatus,
) {
  if (pass || next?.evidence?.stalePass) return "passed";
  if (failure || next?.event === "eject") return "failed";
  if (next) return "unknown";
  if (final.state === "verifying") return "running";
  return final.state === "cancelled" ? "cancelled" : "unknown";
}
function mergeState(receipt: TrainEvent | undefined, final: MergeTrainStatus) {
  if (receipt) return "passed";
  switch (final.state) {
    case "ready":
      return "waiting";
    case "failed":
    case "unknown":
    case "cancelled":
      return final.state;
    case "assembling":
    case "bisected":
    case "coalescing":
    case "landed":
    case "landing":
    case "merged":
    case "reconciling":
    case "verifying":
      return "running";
  }
}
function trainAttempt(
  events: TrainEvent[],
  next: TrainEvent | undefined,
): ActivityRun[] {
  const assembly = events.find((e) => e.event === "assembled");
  const last = events.at(-1);
  if (!assembly || !last) return [];

  const pass = events.find((e) => e.event === "verified");

  const failure = events.find(
    (e) =>
      e.snapshot.state === "bisected" ||
      e.event === "ci-failed" ||
      (e.snapshot.state === "failed" &&
        (e.event === "eject" || e.event === "config-error")),
  );
  const checks = makeCheck({ assembly, pass, failure, next, last });
  if (!pass || next) return [checks];
  return [checks, ...landingRuns(events, checks, pass, last)];
}
type CheckEvents = {
  assembly: TrainEvent;
  pass: TrainEvent | undefined;
  failure: TrainEvent | undefined;
  next: TrainEvent | undefined;
  last: TrainEvent;
};
function checkReason({ next, failure, pass, last }: CheckEvents) {
  return (
    next?.snapshot.reason ??
    failure?.snapshot.reason ??
    pass?.snapshot.reason ??
    last.snapshot.reason
  );
}
function checkEnd({ pass, failure, next, last }: CheckEvents) {
  return (pass ?? failure ?? next ?? last).at;
}
function makeCheck(events: CheckEvents): ActivityRun {
  const { assembly, pass, failure, next, last } = events;
  const train = assembly.snapshot;
  const final = last.snapshot;
  const stale = next?.evidence?.stalePass;
  const state = checkState(pass, failure, next, final);
  const changed = next !== undefined && next.snapshot.baseSha !== train.baseSha;
  const members = train.members
    .filter((m) => m.status === "included")
    .map((m) => ({ batchId: m.batchId, prs: m.members.map((p) => p.pr) }));
  const key = train.id + "-" + String(train.attempt);
  return timed(
    {
      key,
      kind: "checks",
      trainId: train.id,
      parentTrainId: train.parentTrainId,
      attempt: train.attempt,
      members,
      state,
      previousBase: changed,
      baseSha: train.baseSha,
      url: stale?.pipelineUrl ?? final.pipelineUrl ?? null,
      reason: checkReason(events),
      startedAt: assembly.at,
      endedAt: state === "running" ? null : checkEnd(events),
      observed: true,
      ...(failure?.evidence?.isolateBatchId === undefined
        ? {}
        : { isolated: failure.evidence.isolateBatchId }),
    },
    stale?.ci ?? final.ci,
  );
}
function gateFields(event?: TrainEvent) {
  const gate = event?.evidence?.landingGate;
  return {
    url: gate?.pipelineUrl ?? null,
    ...(gate
      ? { blocker: gate.blocker, workflows: gate.workflows.map((w) => w.name) }
      : {}),
  };
}
// A successful merge can follow many polls. Preserve the preceding wait
// separately from the time spent writing to GitHub.
function previousWait(
  events: TrainEvent[],
  checks: ActivityRun,
  pass: TrainEvent,
  claim: TrainEvent | undefined,
): ActivityRun[] {
  const pending = events.findLast(
    (e) => e.event === "pending" && e.snapshot.state === "ready",
  );
  if (
    !pending ||
    !claim ||
    claim.snapshot.revision <= pending.snapshot.revision
  )
    return [];
  return [
    {
      ...checks,
      kind: "wait",
      key: checks.key + "-wait",
      startedAt: pass.at,
      endedAt: claim.at,
      observed: true,
      reason: pending.snapshot.reason,
      ...gateFields(pending),
    },
  ];
}
function landingRuns(
  events: TrainEvent[],
  checks: ActivityRun,
  pass: TrainEvent,
  last: TrainEvent,
) {
  const final = last.snapshot;
  const { key, members } = checks;
  const gate =
    final.state === "ready"
      ? events.findLast(
          (e) => e.event === "pending" && e.snapshot.state === "ready",
        )
      : undefined;
  const receipt = events.find(
    (e) => e.snapshot.state === "landed" || e.snapshot.state === "merged",
  );
  const landed = final.members.filter((m) => m.status === "landed");
  const waiting = final.state === "ready";
  const claim = events.findLast((e) => e.event === "claim-land");
  const merge: ActivityRun = {
    ...checks,
    key: key + "-merge",
    kind: "merge",
    observed: true,
    startedAt: waiting ? pass.at : (claim?.at ?? pass.at),
    endedAt: receipt?.at ?? (final.terminal ? last.at : null),
    state: mergeState(receipt, final),
    members: receipt
      ? members.filter((m) => landed.some((l) => l.batchId === m.batchId))
      : members,
    baseSha: landed.flatMap((m) => m.landedCommits).at(-1) ?? checks.baseSha,
    reason: receipt ? null : final.reason,
    ...gateFields(gate),
  };
  const proof = events.find((e) => e.snapshot.state === "merged") ?? last;
  return [
    ...(receipt ? previousWait(events, checks, pass, claim) : []),
    merge,
    ...mainRuns(merge, proof.snapshot.mainPipeline, proof.at, proof.evidence),
  ];
}

export function trainRuns(events: TrainEvent[]): ActivityRun[] {
  const result: ActivityRun[] = [];
  for (const group of Map.groupBy(events, (e) => e.snapshot.id).values()) {
    const attempts = [
      ...Map.groupBy(group, (e) => e.snapshot.attempt).values(),
    ];
    for (const [i, attempt] of attempts.entries())
      result.push(...trainAttempt(attempt, attempts[i + 1]?.[0]));
  }
  return result;
}

function batchCheck(batch: MergeStatus, passed: BatchEvent | undefined) {
  if (passed) return "passed";
  if (batch.state === "queued") return "waiting";
  if (batch.state === "cancelled") return "cancelled";
  return batch.needsAction ? "unknown" : "running";
}
function batchAttempt(events: BatchEvent[]): ActivityRun[] {
  const first = events[0];
  const last = events.at(-1);
  if (!first || !last) return [];
  const batch = last.snapshot;
  if (
    events.some(
      (e) => e.snapshot.trainId !== undefined || e.event.startsWith("train-"),
    )
  )
    return [];
  const dispatched = events.find((e) => e.snapshot.state === "dispatching");
  const passed = events.find((e) => e.snapshot.state === "ready") ?? dispatched;
  const key = batch.id + "-" + String(batch.attempt);
  const checks: ActivityRun = timed(
    {
      key,
      kind: "checks",
      trainId: null,
      parentTrainId: null,
      attempt: batch.attempt,
      previousBase: false,
      members: [{ batchId: batch.id, prs: batch.members.map((p) => p.pr) }],
      state: batchCheck(batch, passed),
      baseSha: batch.prepared?.baseSha ?? null,
      startedAt: first.at,
      endedAt:
        passed?.at ?? (batch.terminal || batch.needsAction ? last.at : null),
      observed: true,
      reason: passed?.snapshot.reason ?? batch.reason,
      url: batch.pipelineUrl ?? null,
    },
    batch.ci,
  );
  if (!dispatched) return [checks];
  return [checks, ...batchLanding(events, checks, dispatched, last)];
}
function batchLanding(
  events: BatchEvent[],
  checks: ActivityRun,
  dispatched: BatchEvent,
  last: BatchEvent,
) {
  const batch = last.snapshot;
  const key = checks.key;
  const receipt = events.find(
    (e) => e.snapshot.state === "landed" || e.snapshot.state === "merged",
  );
  const merge: ActivityRun = {
    ...checks,
    key: key + "-merge",
    kind: "merge",
    state: receipt
      ? "passed"
      : batch.state === "unknown"
        ? "unknown"
        : batch.needsAction
          ? "failed"
          : "running",
    startedAt: dispatched.at,
    endedAt: receipt?.at ?? (batch.needsAction ? last.at : null),
    observed: true,
    baseSha: batch.commits.at(-1) ?? null,
    url: null,
    reason: receipt ? null : batch.reason,
  };
  return [merge, ...mainRuns(merge, batch.mainPipeline, last.at)];
}
export function standaloneRuns(events: BatchEvent[]) {
  return [
    ...Map.groupBy(
      events,
      (e) => e.snapshot.id + "-" + String(e.snapshot.attempt),
    ).values(),
  ].flatMap((group) => batchAttempt(group));
}
