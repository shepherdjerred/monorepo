import {
  MergeTrainOutcomeSchema,
  MergeTrainWorkSchema,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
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
): Promise<void> {
  if (config.token === "") return;
  const listed = await listPipelines(config, { event: "push", branch });
  const active = listed.filter(
    (entry) =>
      entry.commit === sha &&
      ["created", "pending", "running"].includes(entry.status),
  );
  for (const entry of active) {
    await fetch(
      `${config.baseUrl}/api/repos/${String(config.repoId)}/pipelines/${String(entry.number)}/cancel`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}` },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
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
    trainPipeline: (branch, sha) =>
      readTrainPipeline(woodpeckerConfig, branch, sha),
    cancelTrainPipeline: (branch, sha) =>
      cancelTrainPipeline(woodpeckerConfig, branch, sha),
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

export async function executeMergeTrainWorker(): Promise<MergeTrainOutcome> {
  const work = MergeTrainWorkSchema.parse(await Bun.stdin.json());
  if (work.kind === "land" && MERGE_RELEASE.stage !== "active") {
    return {
      kind: "pending",
      reason: "Merge App dispatch is not active",
    };
  }
  const io = trainWorkerAdapter(work, Bun.env);
  return MergeTrainOutcomeSchema.parse(await runMergeTrainWork(work, io));
}
