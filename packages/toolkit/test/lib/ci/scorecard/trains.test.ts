import { expect, test } from "vitest";
import {
  MergeTrainStatusSchema,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MergeStatusSchema } from "@shepherdjerred/ops-model/merge.ts";
import { formatTrains, trainScorecard } from "#lib/ci/scorecard/trains.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";

const at = (minute: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const window = {
  since: Date.parse(at(0)) / 1000,
  until: Date.parse(at(600)) / 1000,
};
const sha = (pr: number) => String(pr).padStart(40, "a");

function member(pr: number, status: string) {
  return {
    batchId: `MB-${String(pr)}`,
    members: [{ pr, headSha: sha(pr) }],
    status,
    expectedTreeSha: null,
    githubRequestId: null,
    landedCommits: [],
  };
}

function train(
  id: number,
  state: string,
  members: ReturnType<typeof member>[],
  extra: Record<string, unknown> = {},
): MergeTrainStatus {
  return MergeTrainStatusSchema.parse({
    id: `MT-${String(id)}`,
    attempt: 1,
    revision: 1,
    state,
    baseSha: sha(0),
    branchName: null,
    trainSha: null,
    parentTrainId: null,
    members,
    reason: null,
    terminal: true,
    needsAction: false,
    createdAt: at(id),
    updatedAt: at(id),
    ...extra,
  });
}

function batch(
  pr: number,
  minute: number,
  extra: Record<string, unknown> = {},
) {
  return MergeStatusSchema.parse({
    id: `MB-${String(pr)}`,
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr, headSha: sha(pr) }],
    state: "merged",
    needsAction: false,
    terminal: true,
    reason: null,
    commits: [],
    queuePosition: null,
    prepared: null,
    githubRequestId: null,
    createdAt: at(minute),
    updatedAt: at(minute),
    ...extra,
  });
}

function pipeline(id: number, minutes: number): WoodpeckerPipeline {
  return {
    number: id,
    commit: sha(id),
    status: "failure",
    branch: `merge-train/MT-${String(id)}-a1`,
    started: 1000,
    finished: 1000 + minutes * 60,
    workflows: [],
  };
}

const child = (id: number) => ({ parentTrainId: `MT-${String(id)}` });

const trains = [
  // Both halves pass: the failure had no culprit.
  train(1, "bisected", [member(1, "bisected"), member(2, "bisected")]),
  train(2, "merged", [member(1, "landed")], {
    ...child(1),
    landedAt: at(40),
  }),
  train(3, "merged", [member(2, "landed")], {
    ...child(1),
    landedAt: at(50),
  }),
  // PR 4 never lands, so this tree found its culprit.
  train(4, "bisected", [member(3, "bisected"), member(4, "bisected")], {
    flakeRetries: 1,
  }),
  train(5, "merged", [member(3, "landed")], {
    ...child(4),
    landedAt: at(60),
  }),
  train(6, "failed", [member(4, "needs_action")], child(4)),
  train(7, "merged", [member(5, "landed"), member(6, "landed")], {
    landedAt: at(70),
  }),
];

test("finds bisect trees with no culprit and their share of train CI", () => {
  const card = trainScorecard(
    { items: trains },
    { items: [batch(1, 10), batch(2, 10), batch(3, 10)] },
    [1, 2, 3, 4, 5, 6, 7].map((id) => pipeline(id, 10)),
    window,
  );
  expect(card).toMatchObject({
    coveredSince: at(0),
    trains: 7,
    outcomes: { bisected: 2, merged: 4, failed: 1 },
    multiBatchRoots: 3,
    multiBatchRootsBisected: 2,
    bisectTrees: { finished: 2, noCulprit: 1, noCulpritMinutes: 30 },
    pipelineMinutes: 70,
    flakeRetries: 1,
    landedBatches: 5,
    // Batches 5 and 6 are no longer listed: unknown, not zero.
    submitToLand: { count: 3, p50Seconds: 2400, p90Seconds: 3000 },
  });
  expect(formatTrains(card).join("\n")).toContain(
    "43% of train pipeline-minutes (30 of 70)",
  );
});

test("reports the shorter period a capped train list covers", () => {
  const card = trainScorecard(
    { items: trains.slice(3), truncated: true },
    { items: [] },
    [],
    window,
  );
  expect(card.coveredSince).toBe(at(4));
});

test("leaves a tree with a running child out of the finished trees", () => {
  const card = trainScorecard(
    {
      items: [
        train(1, "bisected", [member(1, "bisected"), member(2, "bisected")]),
        train(2, "verifying", [member(1, "included")], {
          ...child(1),
          terminal: false,
        }),
      ],
    },
    { items: [] },
    [],
    window,
  );
  expect(card.bisectTrees.finished).toBe(0);
});

/** A train pipeline that ran between two minutes; no end means it still runs. */
function ran(id: number, from: number, to?: number): WoodpeckerPipeline {
  return {
    ...pipeline(id, 0),
    started: Date.parse(at(from)) / 1000,
    finished: to === undefined ? 0 : Date.parse(at(to)) / 1000,
  };
}
const url = (id: number) => ({
  pipelineUrl: `https://woodpecker.sjer.red/repos/1/pipeline/${String(id)}`,
});
const queued = { state: "queued", terminal: false };

test("counts time a batch waited while no train pipeline was running", () => {
  const card = trainScorecard(
    {
      items: [
        // Failed early, so it has no `ci`: its pipeline supplies the times.
        train(1, "bisected", [member(1, "bisected")], url(1)),
      ],
    },
    {
      items: [
        batch(1, 0, { landedAt: at(120), updatedAt: at(500) }),
        // Needs its owner since minute 180, so it no longer waits on a train.
        batch(2, 60, {
          state: "needs-action",
          terminal: false,
          needsAction: true,
          updatedAt: at(180),
        }),
        batch(3, 540, queued),
      ],
    },
    [
      ran(1, 30, 60),
      ran(2, 45, 90),
      // Nothing waited for part of this one.
      ran(3, 170, 300),
      ran(4, 570),
      // Neither a main run nor a pipeline that never started is a train running.
      { ...ran(5, 0, 600), branch: "main" },
      { ...ran(6, 0, 600), started: 0 },
    ],
    window,
  );
  expect(card.idle).toEqual({
    coveredSince: at(0),
    waitingHours: 4,
    // 0-30, 90-170 and 540-570.
    idleHours: 140 / 60,
    unknownHours: 0,
  });
  expect(formatTrains(card).at(-1)).toBe(
    `  no pipeline    2.3h (58%) of 4.0h with a batch waiting since ${at(0)}; 0.0h more unknown`,
  );
});

test("reports a train whose pipeline cannot be read as unknown, not idle", () => {
  const card = trainScorecard(
    {
      items: [
        train(60, "bisected", [member(1, "bisected")], {
          ...url(60),
          updatedAt: at(120),
        }),
        train(180, "merged", [member(1, "landed")], {
          ...url(180),
          ci: { startedAt: at(180), finishedAt: at(210) },
          updatedAt: at(300),
        }),
        // No pipeline was ever created, so waiting through this is idle.
        train(240, "assembling", [member(1, "included")], { terminal: false }),
      ],
    },
    { items: [batch(1, 0, queued)] },
    [ran(1, 90, 100)],
    window,
  );
  expect(card.idle).toMatchObject({ waitingHours: 10 });
  expect(card.idle.unknownHours).toBeCloseTo(50 / 60);
  expect(card.idle.idleHours).toBeCloseTo((600 - 60 - 30) / 60);
});

test("starts the idle period where a capped batch list starts", () => {
  const items = [
    // Listed first whatever its age, so it does not extend the period.
    batch(1, 10, { needsAction: true, landedAt: at(20) }),
    batch(2, 500, queued),
    batch(3, 280, { landedAt: at(290), updatedAt: at(300) }),
  ];
  const idle = (truncated: boolean) =>
    trainScorecard({ items: [] }, { items, truncated }, [], window).idle;
  expect(idle(true)).toMatchObject({
    coveredSince: at(300),
    waitingHours: 100 / 60,
  });
  expect(idle(false)).toMatchObject({
    coveredSince: at(0),
    waitingHours: 2,
  });
  expect(
    trainScorecard(
      { items: [] },
      { items: items.slice(0, 1), truncated: true },
      [],
      window,
    ).idle,
  ).toMatchObject({ coveredSince: at(600), waitingHours: 0 });
});
