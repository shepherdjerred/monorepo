import {
  MergeShaSchema,
  type MergeMainCoverageTarget,
  type MergeMainPipeline,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  mergeMainProof,
  type AncestorChecker,
  type MainTimings,
  type StaleMainCandidate,
} from "@shepherdjerred/ops-model/merge/main-proof.ts";
import { z } from "zod";
import {
  WoodpeckerClient,
  type WoodpeckerPipelineDetail,
  type WoodpeckerPipelineSummary,
} from "@shepherdjerred/ops-clients/woodpecker.ts";

const MAX_COVERING_CANDIDATES = 3;
const LATEST_GREEN_PAGE_SIZE = 25;
const MAX_LATEST_GREEN_DETAILS = 5;
const HOUR = 3_600_000;
const MAIN_RUN_PAGE_SIZE = 50;
const MAX_MAIN_RUN_PAGES = 10;

const GitHubCompareSchema = z.object({
  status: z.enum(["ahead", "behind", "identical", "diverged"]),
  behind_by: z.number().int().nonnegative(),
});

function mainPush(run: WoodpeckerPipelineSummary): boolean {
  return (
    run.branch === "main" &&
    run.event === "push" &&
    run.ref === "refs/heads/main"
  );
}

function createWoodpeckerClient(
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

function registered(run: WoodpeckerPipelineDetail): boolean {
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

async function findLatestGreenMainPush(input: {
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

async function resolveFailedProof(options: {
  failedProof: MergeMainPipeline & MainTimings;
  failedPipelineId: number;
  client: WoodpeckerClient;
  tip: string;
  laterGreens: readonly WoodpeckerPipelineSummary[];
  isAncestor: AncestorChecker | undefined;
  signal: AbortSignal;
}): Promise<MergeMainPipeline & MainTimings> {
  const {
    failedProof,
    failedPipelineId,
    client,
    tip,
    laterGreens,
    isAncestor,
    signal,
  } = options;
  if (isAncestor === undefined) return failedProof;
  const candidates = laterGreens
    .filter((run) => run.number > failedPipelineId && run.commit !== tip)
    .slice(0, MAX_COVERING_CANDIDATES);
  for (const candidate of candidates) {
    const target = await verifiedGreenTarget(client, candidate, signal).catch(
      () => null,
    );
    if (target === null || target === undefined) continue;
    if (await isAncestor(tip, target.commit, signal).catch(() => false)) {
      return mergeMainProof.asCoveredByLaterMain(failedProof, target);
    }
  }
  return failedProof;
}

function createGitHubCompareAncestorChecker(options: {
  repository: string;
  readToken: (signal: AbortSignal) => Promise<string>;
  request?: (url: string, init: RequestInit) => Promise<Response>;
}): AncestorChecker {
  const request = options.request ?? fetch;
  const cache = new Map<string, boolean>();
  return async (ancestorSha, descendantSha, signal) => {
    if (ancestorSha === descendantSha) return true;
    const key = `${ancestorSha}:${descendantSha}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const token = await options.readToken(signal);
    const response = await request(
      `https://api.github.com/repos/${options.repository}/compare/${ancestorSha}...${descendantSha}`,
      {
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal,
      },
    );
    if (!response.ok) return false;
    const parsed = GitHubCompareSchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!parsed.success) return false;
    const isCovered =
      parsed.data.status === "identical" ||
      (parsed.data.status === "ahead" && parsed.data.behind_by === 0);
    cache.set(key, isCovered);
    return isCovered;
  };
}

async function backfillStaleMainProofs(options: {
  candidates: readonly StaleMainCandidate[];
  maxPerTick: number;
  woodpeckerToken: string;
  isAncestor: AncestorChecker;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  onCovered: (
    id: string,
    coveredBy: MergeMainCoverageTarget,
    signal: AbortSignal,
  ) => Promise<void>;
}): Promise<string[]> {
  const bounded = options.candidates.slice(0, options.maxPerTick);
  if (bounded.length === 0) return [];
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]);
  const latestGreen = await findLatestGreenMainPush({
    token: options.woodpeckerToken,
    signal,
    ...(options.request === undefined ? {} : { request: options.request }),
  });
  if (latestGreen === undefined) return [];
  const cleared: string[] = [];
  for (const item of bounded) {
    if (
      item.failedPipelineId !== undefined &&
      latestGreen.id <= item.failedPipelineId
    ) {
      continue;
    }
    const covered = await options
      .isAncestor(item.tip, latestGreen.commit, signal)
      .catch(() => false);
    if (!covered) continue;
    await options.onCovered(item.id, latestGreen, signal);
    cleared.push(item.id);
  }
  return cleared;
}

function collectMainRuns(
  runs: readonly WoodpeckerPipelineSummary[],
  tip: string,
  state: {
    matches: Map<number, WoodpeckerPipelineSummary>;
    greenByNumber: Map<number, WoodpeckerPipelineSummary>;
    newer: number;
  },
): void {
  for (const run of runs) {
    if (!mainPush(run)) continue;
    if (run.commit === tip) {
      state.matches.set(run.number, run);
      continue;
    }
    state.newer = Math.max(state.newer, run.number);
    if (run.status === "success" && run.finishedAt !== undefined) {
      state.greenByNumber.set(run.number, run);
    }
  }
}

async function findMainRuns(
  client: WoodpeckerClient,
  tip: string,
  landedAt: number,
  signal: AbortSignal,
) {
  const after = new Date(landedAt - 24 * HOUR).toISOString();
  const state = {
    matches: new Map<number, WoodpeckerPipelineSummary>(),
    greenByNumber: new Map<number, WoodpeckerPipelineSummary>(),
    newer: 0,
  };
  let truncated = true;
  for (let page = 1; page <= MAX_MAIN_RUN_PAGES; page++) {
    const runs = await client.pipelines({
      page,
      perPage: MAIN_RUN_PAGE_SIZE,
      branch: "main",
      events: ["push"],
      after,
      signal,
    });
    collectMainRuns(runs, tip, state);
    if (runs.length < MAIN_RUN_PAGE_SIZE) {
      truncated = false;
      break;
    }
  }
  return {
    exact: [...state.matches.values()].toSorted((a, b) => a.number - b.number),
    newer: state.newer,
    laterGreens: [...state.greenByNumber.values()].toSorted(
      (a, b) => b.number - a.number,
    ),
    truncated,
  };
}

export const mergeMainCoverage = {
  mainPush,
  createWoodpeckerClient,
  registered,
  findMainRuns,
  findLatestGreenMainPush,
  resolveFailedProof,
  createGitHubCompareAncestorChecker,
  backfillStaleMainProofs,
} as const;
