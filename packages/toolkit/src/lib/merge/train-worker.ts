import {
  MergeTrainOutcomeSchema,
  MergeTrainProgressReplySchema,
  MergeTrainWorkSchema,
  type MergeTrainDispatch,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import { GitHubClient } from "#lib/ci/github.ts";
import { getMainStatus, readMainTip } from "#lib/ci/main.ts";
import {
  getPipeline,
  listPipelines,
  pipelineUrl,
  WOODPECKER_URL,
  type WoodpeckerConfig,
} from "#lib/woodpecker/ci.ts";
import { readMergeCommitSha } from "./adapter.ts";
import { assembleTrain, cleanupTrain } from "./train-assemble.ts";
import {
  fetchFailedStepLogs,
  fetchFailingStepSummary,
} from "./train-diagnostics.ts";
import { landTrain, verifyTrain, type TrainLandIO } from "./train-land.ts";
import { reconcileTrain } from "./train-reconcile.ts";

async function readTrainPipeline(
  config: WoodpeckerConfig,
  branch: string,
  sha: string,
) {
  const listed = await listPipelines(config, { event: "push", branch });
  const matching = listed.find((entry) => entry.commit === sha);
  if (matching === undefined) return null;
  const pipeline = await getPipeline(matching.number, config);
  return { pipeline, url: pipelineUrl(pipeline, config) };
}

async function cancelTrainPipeline(
  config: WoodpeckerConfig,
  branch: string,
  sha: string,
  expectedNumber?: number,
): Promise<void> {
  if (config.token === "") throw new Error("No Woodpecker cancellation token");
  const listed = await listPipelines(config, { event: "push", branch });
  const active = listed.filter(
    (entry) =>
      entry.commit === sha &&
      ["created", "pending", "running"].includes(entry.status),
  );
  if (
    expectedNumber !== undefined &&
    (active.length !== 1 ||
      active[0]?.number !== expectedNumber ||
      (active[0].rerun_count ?? 0) !== 0)
  ) {
    throw new Error(
      "The observed Merge Train pipeline is no longer the only active original run",
    );
  }
  for (const entry of active) {
    const response = await fetch(
      `${config.baseUrl}/api/repos/${String(config.repoId)}/pipelines/${String(entry.number)}/cancel`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}` },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (expectedNumber !== undefined && !response.ok) {
      throw new Error(
        `Woodpecker cancellation failed (${String(response.status)})`,
      );
    }
  }
}

export async function runMergeTrainWork(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  switch (work.kind) {
    case "assemble":
      return assembleTrain(work, io);
    case "verify":
      return verifyTrain(work, io);
    case "land":
      return landTrain(work, io);
    case "reconcile":
      return reconcileTrain(work, io);
    case "cleanup":
      return cleanupTrain(work, io);
  }
}

export function trainWorkerAdapter(
  work: MergeTrainWork,
  environment: Readonly<Record<string, string | undefined>>,
  record: TrainLandIO["record"],
): TrainLandIO {
  const token = environment["MERGE_GH_TOKEN"];
  if (token?.startsWith("ghs_") !== true) {
    throw new Error("Merge train requires a GitHub App installation token");
  }
  const woodpeckerToken = environment["MERGE_WOODPECKER_TOKEN"]?.trim() ?? "";
  if (
    woodpeckerToken === "" &&
    (work.kind === "verify" || work.kind === "land")
  ) {
    throw new Error("Merge train requires a Woodpecker token");
  }
  const github = new GitHubClient(token);
  const woodpeckerConfig: WoodpeckerConfig = {
    token: woodpeckerToken,
    baseUrl: WOODPECKER_URL,
    repoId: 1,
  };
  const send = (
    path: string,
    init: {
      method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
      body?: string;
    },
  ) =>
    fetch(`https://api.github.com${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2026-03-10",
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });

  return {
    main: () => readMainTip(github),
    mainStatus: () => getMainStatus(github, woodpeckerConfig),
    mergeCommit: (pr) => readMergeCommitSha(github, pr),
    record,
    trainPipeline: (branch, sha) =>
      readTrainPipeline(woodpeckerConfig, branch, sha),
    cancelTrainPipeline: (branch, sha, number) =>
      cancelTrainPipeline(woodpeckerConfig, branch, sha, number),
    failingStepSummary: (pipeline) =>
      fetchFailingStepSummary(pipeline, woodpeckerConfig),
    failedStepLogs: (pipeline) =>
      fetchFailedStepLogs(pipeline, woodpeckerConfig),
    read: async (path) => {
      const response = await send(path, { method: "GET" });
      if (!response.ok) {
        throw new Error(`GitHub read failed (${String(response.status)})`);
      }
      return response.json();
    },
    send: (path, init) => {
      if (
        work.kind !== "assemble" &&
        work.kind !== "land" &&
        work.kind !== "cleanup" &&
        !(work.kind === "verify" && init.method === "DELETE")
      ) {
        throw new Error("GitHub write requires assemble, land, or cleanup");
      }
      return send(path, init);
    },
    put:
      work.kind === "land"
        ? (path, body) => send(path, { method: "PUT", body })
        : () => {
            throw new Error("Merge train PUT requires land work");
          },
  };
}

type ParentLines = Pick<AsyncIterator<string>, "next">;

/** Report one landing step to the worker that started this process, and wait
 * for its answer. It holds the Hub credential; this process never does. Any
 * answer but a clear yes, including a closed pipe, means nothing was stored. */
export async function recordThroughParent(
  step: Omit<MergeTrainDispatch, "kind">,
  lines: ParentLines,
  write: (line: string) => void,
): Promise<boolean> {
  write(
    JSON.stringify({ kind: "dispatch", ...step } satisfies MergeTrainDispatch),
  );
  const answer = await lines.next();
  if (answer.done === true) return false;
  try {
    return MergeTrainProgressReplySchema.parse(JSON.parse(answer.value))
      .recorded;
  } catch {
    return false;
  }
}

export async function executeMergeTrainWorker(
  lines: ParentLines,
  write: (line: string) => void,
): Promise<MergeTrainOutcome> {
  const first = await lines.next();
  const work = MergeTrainWorkSchema.parse(
    JSON.parse(z.string().parse(first.value)),
  );
  if (work.kind === "land" && MERGE_RELEASE.stage !== "active") {
    return {
      kind: "pending",
      reason: "Merge App dispatch is not active",
    };
  }
  const io = trainWorkerAdapter(work, Bun.env, (step) =>
    recordThroughParent(step, lines, write),
  );
  return MergeTrainOutcomeSchema.parse(await runMergeTrainWork(work, io));
}
