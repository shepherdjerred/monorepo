import type {
  WoodpeckerClient,
  WoodpeckerPipelineDetail,
  WoodpeckerPipelineSummary,
} from "@shepherdjerred/ops-clients/woodpecker.ts";
import type {
  MergeMainPipeline,
  MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  createWoodpeckerClient,
  mainPush,
  registered,
  resolveFailedProof,
  type AncestorChecker,
  type MainTimings,
} from "./merge-main-coverage.ts";

const HOUR = 3_600_000;
const PROOF_TIMEOUT = 4 * HOUR;
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const MAX_LINKS = 100;
const inProgress = new Set(["created", "blocked", "pending", "running"]);
const interrupted = new Set(["killed", "canceled", "skipped"]);

type ProofRequest = {
  commits: string[];
  landedAt: string;
  token: string;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  isAncestor?: AncestorChecker;
};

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

async function findRuns(
  client: WoodpeckerClient,
  tip: string,
  landedAt: number,
  signal: AbortSignal,
) {
  // GitHub readback can lag the push. Search across the landing boundary,
  // including duplicate webhook deliveries and overlapping API pages. Filter to
  // main on the server: merge-train branch pushes outnumber main pushes and
  // would otherwise exhaust the page limit on a busy day.
  const after = new Date(landedAt - 24 * HOUR).toISOString();
  const state = {
    matches: new Map<number, WoodpeckerPipelineSummary>(),
    greenByNumber: new Map<number, WoodpeckerPipelineSummary>(),
    newer: 0,
  };
  let truncated = true;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const runs = await client.pipelines({
      page,
      perPage: PAGE_SIZE,
      branch: "main",
      events: ["push"],
      after,
      signal,
    });
    collectMainRuns(runs, tip, state);
    if (runs.length < PAGE_SIZE) {
      truncated = false;
      break;
    }
  }
  const exact = [...state.matches.values()].toSorted(
    (a, b) => a.number - b.number,
  );
  const laterGreens = [...state.greenByNumber.values()].toSorted(
    (a, b) => b.number - a.number,
  );
  return { exact, newer: state.newer, laterGreens, truncated };
}

function verdict(
  runs: WoodpeckerPipelineSummary[],
  newer: number,
  expired: boolean,
): Pick<MergeMainPipeline, "status" | "reason"> & {
  selected?: WoodpeckerPipelineSummary;
} {
  const active = runs.some((run) => inProgress.has(run.status));
  if (active || runs.length === 0)
    return {
      status: expired ? "missing" : "pending",
      reason: expired
        ? "No complete main CI proof within four hours of landing"
        : active
          ? "Exact main push in progress"
          : "Waiting for the exact main push",
    };
  const complete = runs.filter((run) => !interrupted.has(run.status));
  const selected = complete[0] ?? runs.at(-1);
  if (selected === undefined) throw new Error("Missing exact pipeline");
  if (complete.length > 1)
    return {
      status: "ambiguous",
      reason:
        "Competing exact main push verdicts. Inspect all publication attempts.",
    };
  if (complete.length === 0 && newer > selected.number)
    return {
      status: "superseded",
      selected,
      reason:
        "Exact push interrupted with a later main push present. Verify coverage in Delivery.",
    };
  if (selected.status !== "success" || selected.finishedAt === undefined)
    return {
      status: "failed",
      selected,
      reason:
        "Exact main push did not finish successfully (" + selected.status + ")",
    };
  return {
    status: "success",
    selected,
    reason: "Exact main push completed verification and Delivery registration",
  };
}

function duplicateStarted(detail: WoodpeckerPipelineDetail): boolean {
  return (
    detail.startedAt !== undefined ||
    detail.workflows.some(
      (workflow) =>
        workflow.startedAt !== undefined || workflow.state === "success",
    )
  );
}

async function verifyExactGreenRuns(options: {
  client: WoodpeckerClient;
  tip: string;
  exact: readonly WoodpeckerPipelineSummary[];
  selected: WoodpeckerPipelineSummary;
  links: { urls: string[]; duplicateCount: number };
  result: Pick<MergeMainPipeline, "status" | "reason">;
  laterGreens: readonly WoodpeckerPipelineSummary[];
  isAncestor: AncestorChecker | undefined;
  signal: AbortSignal;
}): Promise<MergeMainPipeline & MainTimings> {
  const {
    client,
    tip,
    exact,
    selected,
    links,
    result,
    laterGreens,
    isAncestor,
    signal,
  } = options;
  const identity = { id: selected.number, url: selected.url };
  let mainWorkflows: MainTimings["mainWorkflows"];
  for (const run of exact) {
    const detail = await client.pipeline(run.number, signal);
    if (
      !mainPush(detail) ||
      detail.commit !== tip ||
      detail.status !== run.status ||
      detail.attempt !== run.attempt
    ) {
      return {
        ...links,
        status: "ambiguous",
        reason:
          "Main pipeline identity or attempt changed while collecting evidence",
      };
    }
    if (run.number === selected.number) {
      mainWorkflows = detail.workflows
        .filter(({ name }) => name === "verify" || name === "delivery-publish")
        .map(({ name, state, startedAt, finishedAt }) => ({
          name,
          state,
          startedAt,
          finishedAt,
        }));
      if (!registered(detail) || detail.finishedAt === undefined) {
        return resolveFailedProof({
          failedProof: {
            ...links,
            ...identity,
            mainWorkflows,
            status: "failed",
            reason:
              "Missing successful verify or delivery-publish workflow on the exact push",
          },
          failedPipelineId: selected.number,
          client,
          tip,
          laterGreens,
          isAncestor,
          signal,
        });
      }
    } else if (duplicateStarted(detail)) {
      // An interrupted duplicate that already ran might have published. Never
      // select a green attempt over uncertain side effects from another run.
      return {
        ...links,
        status: "ambiguous",
        reason:
          "An interrupted duplicate also started. Inspect competing publication attempts.",
      };
    }
  }
  return { ...links, ...identity, ...result, mainWorkflows };
}

async function proof(options: {
  client: WoodpeckerClient;
  tip: string;
  landedAt: number;
  isAncestor: AncestorChecker | undefined;
  signal: AbortSignal;
}): Promise<MergeMainPipeline & MainTimings> {
  const { client, tip, landedAt, isAncestor, signal } = options;
  const { exact, newer, laterGreens, truncated } = await findRuns(
    client,
    tip,
    landedAt,
    signal,
  );
  const links = {
    urls: exact.slice(0, MAX_LINKS).map((run) => run.url),
    duplicateCount: Math.max(0, exact.length - 1),
  };
  if (truncated || exact.length > MAX_LINKS)
    return {
      ...links,
      status: "ambiguous",
      reason:
        "Main push history exceeds the scan page limit. Inspect Woodpecker directly.",
    };
  const { selected, ...result } = verdict(
    exact,
    newer,
    Date.now() - landedAt >= PROOF_TIMEOUT,
  );
  if (selected === undefined) return { ...links, ...result };
  if (result.status !== "success") {
    const baseProof: MergeMainPipeline & MainTimings = {
      ...links,
      id: selected.number,
      url: selected.url,
      ...result,
    };
    if (result.status !== "failed") return baseProof;
    return resolveFailedProof({
      failedProof: baseProof,
      failedPipelineId: selected.number,
      client,
      tip,
      laterGreens,
      isAncestor,
      signal,
    });
  }
  return verifyExactGreenRuns({
    client,
    tip,
    exact,
    selected,
    links,
    result,
    laterGreens,
    isAncestor,
    signal,
  });
}

/** A main push cannot undo a GitHub landing. Keep its evidence independent
 * of merge waiters and never issue another provider mutation here. */
export async function observeMergeMain(
  input: ProofRequest,
): Promise<MergeOutcome> {
  const { outcome } = await observeMergeMainWithEvidence(input);
  return outcome;
}

/** Retain workflow clocks only from the already-read exact push. Keep the
 * strict batch and train snapshots independent of these observations. */
export async function observeMergeMainWithEvidence(
  input: ProofRequest,
): Promise<{ outcome: MergeOutcome } & MainTimings> {
  const { commits, signal, token } = input;
  const tip = commits.at(-1);
  if (tip === undefined) throw new Error("Missing main tip");
  const landedAt = Date.parse(input.landedAt);
  const client = createWoodpeckerClient(token, input.request);
  let observation: MergeMainPipeline & MainTimings;
  try {
    observation = await proof({
      client,
      tip,
      landedAt,
      isAncestor: input.isAncestor,
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    });
  } catch {
    signal.throwIfAborted();
    observation = {
      status: Date.now() - landedAt >= PROOF_TIMEOUT ? "missing" : "pending",
      reason: "Cannot read the exact main push from Woodpecker",
      urls: [],
      duplicateCount: 0,
    };
  }
  const { mainWorkflows, ...mainPipeline } = observation;
  const outcome: MergeOutcome =
    mainPipeline.status === "pending"
      ? { kind: "landed", commits, reason: mainPipeline.reason, mainPipeline }
      : { kind: "merged", commits, mainPipeline };
  return { outcome, mainWorkflows };
}
