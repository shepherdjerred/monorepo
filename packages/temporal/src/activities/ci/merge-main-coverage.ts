import {
  WoodpeckerClient,
  type WoodpeckerPipelineDetail,
  type WoodpeckerPipelineSummary,
} from "@shepherdjerred/ops-clients/woodpecker.ts";
import {
  MergeShaSchema,
  type MergeMainCoverageTarget,
  type MergeMainPipeline,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainEvidence } from "@shepherdjerred/ops-model/merge-train.ts";

export type MainTimings = Pick<MergeTrainEvidence, "mainWorkflows">;

const MAX_COVERING_CANDIDATES = 3;
const LATEST_GREEN_PAGE_SIZE = 25;
const MAX_LATEST_GREEN_DETAILS = 5;

/**
 * Verifies whether `ancestorSha` is in `descendantSha`'s Git history on `main`.
 * Callers must fail closed (return `false`) on any unknown or diverged result.
 */
export type AncestorChecker = (
  ancestorSha: string,
  descendantSha: string,
  signal: AbortSignal,
) => Promise<boolean>;

export function mainPush(run: WoodpeckerPipelineSummary): boolean {
  return (
    run.branch === "main" &&
    run.event === "push" &&
    run.ref === "refs/heads/main"
  );
}

export function createWoodpeckerClient(
  token: string,
  request?: (url: string, init: RequestInit) => Promise<Response>,
) {
  return new WoodpeckerClient({
    baseUrl: "https://woodpecker.sjer.red",
    repoId: 1,
    token,
    fetch: (url, init) =>
      (request ?? fetch)(String(url), { ...init, redirect: "error" }),
  });
}

export function registered(run: WoodpeckerPipelineDetail): boolean {
  return ["verify", "delivery-publish"].every((name) => {
    const workflows = run.workflows.filter(
      (workflow) => workflow.name === name,
    );
    return workflows.length === 1 && workflows[0]?.state === "success";
  });
}

async function verifiedGreenTarget(
  client: WoodpeckerClient,
  run: WoodpeckerPipelineSummary,
  signal: AbortSignal,
): Promise<MergeMainCoverageTarget | undefined> {
  if (!MergeShaSchema.safeParse(run.commit).success) return undefined;
  const detail = await client.pipeline(run.number, signal);
  if (
    !mainPush(detail) ||
    detail.commit !== run.commit ||
    detail.status !== "success" ||
    detail.finishedAt === undefined ||
    !registered(detail)
  ) {
    return undefined;
  }
  return { id: detail.number, url: detail.url, commit: detail.commit };
}

/** Finds the latest green `main` push pipeline whose `verify` and
 * `delivery-publish` workflows both succeeded. Bounded to one page and at most
 * five detail reads. */
export async function findLatestGreenMainPush(input: {
  token: string;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<MergeMainCoverageTarget | undefined> {
  const client = createWoodpeckerClient(input.token, input.request);
  const runs = await client.pipelines({
    page: 1,
    perPage: LATEST_GREEN_PAGE_SIZE,
    branch: "main",
    events: ["push"],
    signal: input.signal,
  });
  const candidates = runs
    .filter(
      (run) =>
        mainPush(run) &&
        run.status === "success" &&
        run.finishedAt !== undefined,
    )
    .toSorted((a, b) => b.number - a.number)
    .slice(0, MAX_LATEST_GREEN_DETAILS);
  for (const candidate of candidates) {
    const target = await verifiedGreenTarget(client, candidate, input.signal);
    if (target !== undefined) return target;
  }
  return undefined;
}

async function findCoveringGreenMain(options: {
  client: WoodpeckerClient;
  tip: string;
  failedPipelineId: number;
  laterGreens: readonly WoodpeckerPipelineSummary[];
  isAncestor: AncestorChecker | undefined;
  signal: AbortSignal;
}): Promise<MergeMainCoverageTarget | undefined> {
  const { client, tip, failedPipelineId, laterGreens, isAncestor, signal } =
    options;
  if (isAncestor === undefined) return undefined;
  const candidates = laterGreens
    .filter((run) => run.number > failedPipelineId && run.commit !== tip)
    .slice(0, MAX_COVERING_CANDIDATES);
  for (const candidate of candidates) {
    const target = await verifiedGreenTarget(client, candidate, signal).catch(
      () => null,
    );
    if (target === null || target === undefined) continue;
    const covered = await isAncestor(tip, target.commit, signal).catch(
      () => false,
    );
    if (covered) return target;
  }
  return undefined;
}

function asCoveredByLaterMain(
  failed: MergeMainPipeline & MainTimings,
  coveredBy: MergeMainCoverageTarget,
): MergeMainPipeline & MainTimings {
  return {
    ...failed,
    status: "covered-by-later-main",
    reason:
      `Covered by later green main pipeline #${String(coveredBy.id)} (was: ${failed.reason})`.slice(
        0,
        2000,
      ),
    coveredBy,
  };
}

export async function resolveFailedProof(options: {
  failedProof: MergeMainPipeline & MainTimings;
  failedPipelineId: number;
  client: WoodpeckerClient;
  tip: string;
  laterGreens: readonly WoodpeckerPipelineSummary[];
  isAncestor: AncestorChecker | undefined;
  signal: AbortSignal;
}): Promise<MergeMainPipeline & MainTimings> {
  const coveredBy = await findCoveringGreenMain(options);
  return coveredBy === undefined
    ? options.failedProof
    : asCoveredByLaterMain(options.failedProof, coveredBy);
}
