import { createWorkflowTestWorker } from "#workflows/test-support.ts";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { assertScopedMovieActivityBudgets } from "#activities/media/testing/history.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const current = new URL("acquisition.ts", import.meta.url).pathname;
const historical = new URL(
  "acquisition-before-preparation.fixture.ts",
  import.meta.url,
).pathname;

async function runPreparation(
  mode: "prepared" | "blocked",
  workflowsPath = current,
  overlap: "none" | "fresh" | "resumed" | "expired" | "uncertain" = "none",
  checkpoints: {
    staging?: number;
    phases?: readonly ("expose" | "prepare" | "publish" | "retire")[];
  } = {},
) {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const mediaId = crypto.randomUUID();
  const input = {
    schemaVersion: 4,
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    scope: { rootMediaId: mediaId, mediaId, edition: "extended_cut" },
  };
  const calls: string[] = [];
  let preparing = 0;
  let retiring = 0;
  let preflightPolling = 0;
  let inspections = 0;
  let promoted = false;
  const pending = new Set(checkpoints.phases);
  const checkpoint = { reason: "movie_staging_checkpoint" };
  const batchCheckpoint = {
    reason: "upgrade_publication_reconciliation_pending",
    checkpointed: true,
  };
  const files = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    activities: {
      inspectAndStageMovieV4: (raw: unknown) => {
        expect(raw).toEqual(
          workflowsPath === current
            ? { ...input, verifyUpgradeBeforeReplaceV1: true }
            : input,
        );
        calls.push("inspect");
        if (inspections++ < (checkpoints.staging ?? 0))
          return Promise.resolve({ status: "blocked", ...checkpoint });
        return Promise.resolve({
          status: "staged",
          ...(overlap === "none" ? {} : { upgradeOverlap: true }),
        });
      },
      exposeMediaUpgradeV1: (raw: unknown) => {
        expect(raw).toEqual({ ...input, kind: "movie", batchIndex: 0 });
        calls.push("expose");
        return Promise.resolve(
          pending.delete("expose")
            ? { status: "protected", ...batchCheckpoint }
            : { status: "exposed", nextBatchIndex: null },
        );
      },
      abortMediaUpgradeV1: () => {
        calls.push("abort");
        return Promise.resolve({ status: "aborted", nextBatchIndex: null });
      },
      prepareMoviePublicationV4: (raw: unknown) => {
        expect(raw).toEqual(input);
        calls.push("prepare");
        if (pending.delete("prepare"))
          return Promise.resolve({ status: "blocked", ...checkpoint });
        if (overlap === "expired" && ++preparing === 1)
          return Promise.resolve({
            status: "blocked",
            reason: "upgrade_overlap_verification_expired",
          });
        return Promise.resolve(
          mode === "prepared"
            ? { status: "prepared" }
            : {
                status: "blocked",
                reason: "publication_preparation_protected",
              },
        );
      },
      promoteMovieFilesV4: (raw: unknown) => {
        expect(raw).toEqual(input);
        calls.push("publish");
        if (pending.delete("publish"))
          return Promise.resolve({ status: "blocked", ...checkpoint });
        promoted = overlap !== "none";
        return Promise.resolve({ status: "published" });
      },
      retireMediaUpgradeAliasV1: (raw: unknown) => {
        expect(raw).toEqual({ ...input, kind: "movie", batchIndex: 0 });
        calls.push("retire alias");
        if (pending.delete("retire"))
          return Promise.resolve({ status: "protected", ...batchCheckpoint });
        if (overlap === "expired" && ++retiring === 1)
          return Promise.resolve({
            status: "protected",
            reason: "upgrade_canonical_verification_expired",
          });
        return Promise.resolve({ status: "retired", nextBatchIndex: null });
      },
    },
  });
  const network = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      observeMovieAcquisitionV4: () =>
        Promise.resolve(
          promoted || overlap === "resumed"
            ? {
                status: "ready",
                reason: "resume_committed_publication",
                upgradeOverlap: true,
              }
            : { status: "ready", reason: null },
        ),
      verifyMediaUpgradeInPlexV1: (raw: { phase?: "canonical" }) => {
        const canonical = raw.phase === "canonical";
        expect(raw).toEqual({
          ...input,
          kind: "movie",
          ...(canonical ? { phase: "canonical" } : {}),
        });
        calls.push(canonical ? "verify canonical" : "verify overlap");
        if (overlap === "uncertain")
          return Promise.reject(
            new Error("Fixture verification response lost"),
          );
        if (!canonical && overlap === "expired" && ++preflightPolling === 1)
          return Promise.resolve({
            status: "waiting",
            reason: "metadata_changed",
          });
        return Promise.resolve({ status: "verified" });
      },
      publishMovieWithRollbackV4: () => {
        calls.push("plex");
        return Promise.resolve({ status: "available", reason: null });
      },
      publishMovieToPlexV4: () => {
        calls.push("plex");
        return Promise.resolve({ status: "available", reason: null });
      },
      finalizeMovieAcquisitionV4: () => {
        calls.push("finalize");
        return Promise.resolve();
      },
      finishMediaOperation: (value: {
        status: string;
        reason: string | null;
      }) => {
        calls.push(`finish:${value.status}:${String(value.reason)}`);
        return Promise.resolve();
      },
    },
  });
  const workflow = await createWorkflowTestWorker(environment, workflowsPath);
  const running = [files.run(), network.run()];
  try {
    const handle = await environment.client.workflow.start(
      "acquireMovieEditionV4Workflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [{ ...input, submitted: true }],
      },
    );
    const completed = handle.result();
    const result: unknown = await workflow.runUntil(
      overlap === "uncertain"
        ? expect(completed).rejects.toMatchObject({
            cause: { cause: { message: "Fixture verification response lost" } },
          })
        : completed,
    );
    const history = await handle.fetchHistory();
    assertScopedMovieActivityBudgets(history);
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(current) },
      history,
    );
    return { result, calls, history };
  } finally {
    files.shutdown();
    network.shutdown();
    await Promise.all(running);
    await environment.teardown();
  }
}

test("a new scoped acquisition commits its separate preparation before publishing with original Activity budgets and replays", async () => {
  const result = await runPreparation("prepared");
  expect(result.result).toEqual({ status: "completed" });
  expect(result.calls).toEqual([
    "inspect",
    "prepare",
    "publish",
    "plex",
    "finalize",
    "finish:completed:null",
  ]);
}, 60_000);

test("a movie upgrade resumes all file proof checkpoints and retires its verified alias once", async () => {
  const result = await runPreparation("prepared", current, "fresh", {
    phases: ["expose", "prepare", "publish", "retire"],
  });
  expect(result.result).toEqual({ status: "completed" });
  expect(result.calls).toEqual([
    "inspect",
    "expose",
    "inspect",
    "expose",
    "verify overlap",
    "prepare",
    "inspect",
    "expose",
    "verify overlap",
    "prepare",
    "publish",
    "inspect",
    "expose",
    "verify overlap",
    "prepare",
    "publish",
    "verify canonical",
    "retire alias",
    "verify canonical",
    "retire alias",
    "plex",
    "finalize",
    "finish:completed:null",
  ]);
}, 60_000);

test("durable staging checkpoints resume the same acquisition before publishing", async () => {
  const result = await runPreparation("prepared", current, "none", {
    staging: 2,
  });
  expect(result.result).toEqual({ status: "completed" });
  expect(result.calls).toEqual([
    "inspect",
    "inspect",
    "inspect",
    "prepare",
    "publish",
    "plex",
    "finalize",
    "finish:completed:null",
  ]);
}, 60_000);

test("a protected preparation cannot publish files or claim Plex availability and replays", async () => {
  const result = await runPreparation("blocked");
  expect(result.result).toEqual({
    status: "blocked",
    reason: "publication_preparation_protected",
  });
  expect(result.calls).toEqual([
    "inspect",
    "prepare",
    "finish:reconciling:publication_preparation_protected",
  ]);
}, 60_000);

test.each(["fresh", "resumed"] as const)(
  "a %s named movie upgrade verifies the canonical path before alias retirement and replays",
  async (mode) => {
    const result = await runPreparation("prepared", current, mode);
    expect(result.result).toEqual({ status: "completed" });
    expect(result.calls).toEqual([
      ...(mode === "fresh"
        ? ["inspect", "expose", "verify overlap", "prepare", "publish"]
        : []),
      "verify canonical",
      "retire alias",
      "plex",
      "finalize",
      "finish:completed:null",
    ]);
  },
  60_000,
);

test("expired overlap and canonical receipts refresh their proofs without restaging or re-exposing", async () => {
  const result = await runPreparation("prepared", current, "expired");
  expect(result.result).toEqual({ status: "completed" });
  expect(result.calls).toEqual([
    "inspect",
    "expose",
    "verify overlap",
    "verify overlap",
    "prepare",
    "verify overlap",
    "prepare",
    "publish",
    "verify canonical",
    "retire alias",
    "verify canonical",
    "retire alias",
    "plex",
    "finalize",
    "finish:completed:null",
  ]);
}, 60_000);

test("an uncertain verification response leaves the exposed alias for reconciliation", async () => {
  const result = await runPreparation("prepared", current, "uncertain");
  expect(result.calls).toEqual([
    "inspect",
    "expose",
    "verify overlap",
    "verify overlap",
    "finish:reconciling:movie_operation_failed",
  ]);
}, 60_000);

test("the literal pre-preparation acquisition body replays without scheduling the new Activity", async () => {
  expect(
    createHash("sha256")
      .update(await readFile(historical))
      .digest("hex"),
  ).toBe("dd15660b0d10ef5a4dd8aea08ba46ffeff4cd91339b6a651ff223eaa7cececb8");
  const result = await runPreparation("prepared", historical);
  expect(result.result).toEqual({ status: "completed" });
  expect(result.calls).toEqual([
    "inspect",
    "publish",
    "plex",
    "finalize",
    "finish:completed:null",
  ]);
  expect(
    result.history.events?.some(
      (event) =>
        event.markerRecordedEventAttributes?.markerName === "core_patch",
    ),
  ).toBe(false);
}, 60_000);
