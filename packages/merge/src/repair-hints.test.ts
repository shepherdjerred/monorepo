import { listenForServerErrors } from "@shepherdjerred/errors-config/testing";
import {
  MergeListSchema,
  MergeOwnerListSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { Hono } from "hono";
import { expect, onTestFinished, test, vi } from "vitest";
import { createMergeHubServer } from "./hub-server.ts";
import { repairHints } from "./domain/repair-hints.ts";
import { MergeStore } from "./infrastructure/store.ts";

const time = "2026-12-28T21:54:37.000Z";
const now = Date.parse(time) + 60_000;
const headSha = "a".repeat(40);
const member = { pr: 7600, headSha };
const batch: MergeStatus = {
  id: "MB-894",
  mode: "single",
  attempt: 1,
  revision: 4,
  members: [member],
  state: "queued",
  trainId: "MT-771",
  needsAction: false,
  commits: [],
  prepared: null,
  githubRequestId: null,
  reason: null,
  terminal: false,
  queuePosition: 3,
  createdAt: time,
  updatedAt: time,
};
const included = {
  batchId: batch.id,
  members: [member],
  status: "included" as const,
  expectedTreeSha: null,
  githubRequestId: null,
  landedCommits: [],
};
const child: MergeTrainStatus = {
  id: "MT-771",
  attempt: 1,
  revision: 1,
  flakeRetries: 0,
  state: "assembling",
  baseSha: "b".repeat(40),
  trainSha: null,
  parentTrainId: "MT-767",
  branchName: null,
  members: [included],
  terminal: false,
  needsAction: false,
  reason: null,
  createdAt: time,
  updatedAt: time,
};
const reason =
  "Merge Train CI #32792 failed (ci-complete, verify). Likely culprit: #7600 (@shepherdjerred/root-scripts#test:ci:ci: only batch touching scripts/)";
const parent: MergeTrainStatus = {
  ...child,
  id: "MT-767",
  parentTrainId: null,
  state: "bisected",
  terminal: true,
  trainSha: "c".repeat(40),
  pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/32792",
  reason,
  members: [
    {
      ...included,
      batchId: "MB-892",
      members: [{ pr: 7596, headSha: "d".repeat(40) }],
      status: "bisected",
    },
    { ...included, status: "bisected" },
  ],
};
const hint = {
  batchId: batch.id,
  attempt: 1,
  trainId: child.id,
  parentTrainId: parent.id,
  ...member,
  pipeline: 32_792,
  failedAt: time,
};

test("only exposes typed identifiers for an active child of a failed verification", () => {
  expect(repairHints([batch], [child, parent], now)).toEqual([hint]);
  const early = {
    ...parent,
    reason:
      "Merge Train CI #32792 failed early (verify). Likely culprit: #7600 (reported source)",
  };
  expect(
    repairHints([batch], [early, { ...child, state: "verifying" }], now),
  ).toEqual([hint]);
  expect(repairHints([batch], [child], now)).toEqual([]);
  expect(repairHints([batch], [parent], now)).toEqual([]);
  expect(repairHints([batch], [child, parent], Date.parse(time) - 1)).toEqual(
    [],
  );
  expect(repairHints([batch], [child, parent], now + 9 * 60_000)).toEqual([]);
});

test("no owner advice for stale, unrelated or ambiguous evidence", () => {
  for (const text of [
    null,
    "Likely culprit: #7600",
    "untrusted output " + reason,
    reason.replace("32792", "32793"),
    reason.replace("#7600", "#7596"),
    reason.replace("verify", "images"),
    reason + "\n" + reason,
    reason.replace("Likely culprit", "Split suggestion"),
  ])
    expect(
      repairHints([batch], [child, { ...parent, reason: text }], now),
    ).toEqual([]);
  const changed = {
    ...included,
    members: [{ ...member, headSha: "d".repeat(40) }],
  };
  for (const update of [
    { state: "ready" },
    { state: "landing" },
    { terminal: true },
    { incidentId: "INC-1" },
    { baseSha: "d".repeat(40) },
    { attempt: 2 },
    { members: [changed] },
    { members: [{ ...included, status: "evicted_conflict" }] },
  ] satisfies Partial<MergeTrainStatus>[])
    expect(
      repairHints([batch], [{ ...child, ...update }, parent], now),
    ).toEqual([]);
  for (const update of [
    { state: "failed" },
    { terminal: false },
    { incidentId: "INC-1" },
    { members: [changed] },
    {
      members: [
        { ...included, status: "bisected" },
        { ...included, batchId: "MB-1", status: "bisected" },
      ],
    },
  ] satisfies Partial<MergeTrainStatus>[])
    expect(
      repairHints([batch], [child, { ...parent, ...update }], now),
    ).toEqual([]);
  for (const update of [
    { state: "needs-action" },
    { mode: "atomic" },
    { incidentId: "INC-1" },
    { terminal: true },
    { producer: "ci-image-pin" },
    { members: changed.members },
    { id: "MB-893" },
    { trainId: "MT-772" },
  ] satisfies Partial<MergeStatus>[])
    expect(
      repairHints([{ ...batch, ...update }], [child, parent], now),
    ).toEqual([]);
});

test("the existing read credential opts in without exposing train contents", async () => {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const read = "o".repeat(32);
  const hub = createMergeHubServer({
    databaseUrl: "postgresql://merge:merge@127.0.0.1:1/merge",
    opsIngestToken: read,
    workerToken: "w".repeat(32),
    verifyOperator: () => Promise.resolve({ login: "jerred" }),
  });
  onTestFinished(async () => {
    vi.restoreAllMocks();
    await hub.close();
  });
  vi.spyOn(Date, "now").mockReturnValue(now);
  const list = vi.spyOn(MergeStore.prototype, "list").mockResolvedValue({
    items: [batch],
    truncated: false,
  });
  const trains = vi
    .spyOn(MergeStore.prototype, "listTrains")
    .mockResolvedValue({ items: [child, parent], truncated: false });
  const app = new Hono();
  hub.register(app);
  const path = "/internal/v1/batches",
    query = path + "?repairHints=true";
  const headers = { authorization: "Bearer " + read };
  const plain = await app.request(path, { headers });
  expect(MergeListSchema.parse(await plain.json()).items).toEqual([batch]);
  const denied = await app.request(query);
  expect(denied.status).toBe(401);
  list.mockResolvedValueOnce({ items: [], truncated: false });
  const empty = await app.request(query, { headers });
  expect(MergeListSchema.parse(await empty.json()).items).toEqual([]);
  expect(trains).not.toHaveBeenCalled();
  const scoped = await app.request(query, { headers });
  expect(MergeOwnerListSchema.parse(await scoped.json())).toEqual({
    items: [batch],
    truncated: false,
    repairHints: [hint],
  });
  expect(trains).toHaveBeenCalledTimes(1);
  trains.mockRejectedValueOnce(new Error("trains unavailable"));
  const outage = await app.request(query, { headers });
  expect(MergeListSchema.parse(await outage.json()).items).toEqual([batch]);
  expect(await errors.sent()).toContainEqual(
    expect.objectContaining({
      tags: expect.objectContaining({ operation: "merge-repair-hints" }),
    }),
  );
});
