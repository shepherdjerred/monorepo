import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { ActivityRun } from "@shepherdjerred/ops-model/merge-activity.ts";
import { expect, test } from "vitest";
import {
  activityRows,
  mapLayout,
  mainEvidence,
  gateStatus,
  checkPhase,
} from "./map-layout.ts";
import { historyRows, selectableMembers, timeAxis } from "./timeline-layout.ts";

const batch: MergeStatus = {
  id: "MB-1",
  state: "queued",
  mode: "single",
  reason: null,
  attempt: 1,
  revision: 1,
  prepared: null,
  githubRequestId: null,
  needsAction: false,
  terminal: false,
  queuePosition: 1,
  commits: [],
  members: [{ pr: 1, headSha: "a".repeat(40) }],
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
};
const rows = Array.from({ length: 10 }, (_, i) => ({
  ...batch,
  id: "MB-" + String(i + 1),
  trainId: i < 5 ? "MT-1" : undefined,
  members: [{ pr: i + 1, headSha: "a".repeat(40) }],
}));
const run: ActivityRun = {
  key: "MT-1-1",
  kind: "checks",
  trainId: "MT-1",
  parentTrainId: null,
  attempt: 1,
  members: rows
    .slice(0, 5)
    .map((b) => ({ batchId: b.id, prs: b.members.map((m) => m.pr) })),
  baseSha: null,
  state: "running",
  previousBase: false,
  startedAt: batch.createdAt,
  endedAt: null,
  observed: true,
  reason: null,
  url: null,
};

test("the first page follows active merges ahead of blocked submissions", () => {
  const ready: MergeStatus = { ...batch, id: "MB-2", state: "ready" };
  const blocked: MergeStatus = {
    ...batch,
    id: "MB-3",
    state: "needs-action",
    needsAction: true,
  };
  const landing: MergeStatus = { ...batch, id: "MB-4", state: "dispatching" };
  expect(activityRows([blocked, batch, ready, landing], [])).toEqual([
    landing,
    ready,
    batch,
    blocked,
  ]);
});

test("a large group always exposes the selected PR and expansion keeps group order", () => {
  const compact = mapLayout(rows, "MB-5", 5, new Set());
  expect(compact.lanes[0]?.visible.map((e) => e.pr)).toEqual([1, 2, 5]);
  expect(compact.lanes[0]?.current).toBe(compact.lanes[0]?.visible.at(-1));
  const expanded = mapLayout(rows, "MB-5", 5, new Set(["MT-1"]));
  expect(expanded.lanes[0]?.visible.map((e) => e.pr)).toEqual([1, 2, 3, 4, 5]);
  expect(expanded.height).toBeGreaterThan(compact.height);
  expect(expanded.next?.id).toBe("MB-8");
  const last = mapLayout(rows, "MB-10", 10, new Set());
  expect(last.previous?.id).toBe("MB-1");
  expect(last.next).toBeUndefined();
});

test("a merge alone and superseded main checks do not prove publication", () => {
  const merged: MergeStatus = { ...batch, state: "merged" };
  const proof = { reason: "Main check", duplicateCount: 0, urls: [] };
  expect(mainEvidence(merged).publish).toBe("Unconfirmed");
  expect(
    mainEvidence({
      ...merged,
      mainPipeline: { ...proof, status: "superseded" },
    }).publish,
  ).toBe("Unconfirmed");
  expect(
    mainEvidence({ ...merged, mainPipeline: { ...proof, status: "success" } })
      .publish,
  ).toBe("Published");
  expect(
    mainEvidence({
      ...merged,
      mainPipeline: {
        ...proof,
        status: "covered-by-later-main",
        coveredBy: {
          id: 9,
          url: "https://woodpecker.sjer.red/repos/1/pipeline/9",
          commit: "e".repeat(40),
        },
      },
    }),
  ).toEqual({ checks: "Covered", publish: "Covered", tone: "ok" });
});

test("train progress and a hidden merge owner take precedence over a queued batch", () => {
  expect(checkPhase(batch, "ready")).toBe("done");
  expect(checkPhase(batch, "landing")).toBe("done");
  expect(checkPhase(batch, "verifying")).toBe("active");
  const waiting: ActivityRun = {
    ...run,
    kind: "merge",
    state: "waiting",
    blocker: "verification",
  };
  const view = { runs: [waiting], trains: [], rows: [batch] };
  expect(gateStatus(view, batch).detail).toBe("Waiting on main checks");
  const active: MergeStatus = { ...batch, id: "MB-187", state: "dispatching" };
  expect(gateStatus({ ...view, allRows: [active, batch] }, batch)).toEqual({
    label: "Merging",
    detail: active.id,
  });
});

test("the timeline shares an axis across overlapping checks and renders timestamps as points", () => {
  const now = Date.parse(batch.createdAt) + 120_000;
  const pass: ActivityRun = {
    ...run,
    state: "passed",
    startedAt: "2026-12-01T10:01:00Z",
    endedAt: "2026-12-01T10:01:30Z",
  };
  expect(timeAxis([run, pass], now).rows.map((r) => [r.left, r.width])).toEqual(
    [
      [0, 100],
      [50, 25],
    ],
  );
  const marker = timeAxis([{ ...pass, endedAt: pass.startedAt }], now);
  expect(marker.rows[0]?.width).toBe(0);
  expect(marker.ticks).toEqual([marker.origin]);
});

test("keep an old selected run in view and never reassign filtered or historical PRs", () => {
  const runs = Array.from({ length: 25 }, (_, i) => ({
    ...run,
    key: String(i),
  }));
  const selection = { runs, selected: batch.id, pr: 1, runKey: "1" };
  expect(historyRows(selection, false)).toContain(runs[1]);
  expect(historyRows(selection, true)).toHaveLength(runs.length);
  const members = selectableMembers(run, [batch, { ...batch, id: "MB-2" }]);
  expect(members.filter((m) => m.available).map((m) => m.pr)).toEqual([1]);
});
