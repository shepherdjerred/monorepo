import {
  WoodpeckerClient,
  type WoodpeckerPipelineDetail,
  type WoodpeckerPipelineSummary,
} from "@shepherdjerred/ops-clients/woodpecker.ts";
import type {
  MergeMainPipeline,
  MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainEvidence } from "@shepherdjerred/ops-model/merge-train.ts";

type MainTimings = Pick<MergeTrainEvidence, "mainWorkflows">;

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
};

function mainPush(run: WoodpeckerPipelineSummary): boolean {
  return (
    run.branch === "main" &&
    run.event === "push" &&
    run.ref === "refs/heads/main"
  );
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
  const matches = new Map<number, WoodpeckerPipelineSummary>();
  let newer = 0;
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
    for (const run of runs) {
      if (!mainPush(run)) continue;
      if (run.commit === tip) matches.set(run.number, run);
      else newer = Math.max(newer, run.number);
    }
    if (runs.length < PAGE_SIZE) {
      truncated = false;
      break;
    }
  }
  const exact = [...matches.values()].toSorted((a, b) => a.number - b.number);
  return { exact, newer, truncated };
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

function registered(run: WoodpeckerPipelineDetail): boolean {
  return ["verify", "delivery-publish"].every((name) => {
    const workflows = run.workflows.filter(
      (workflow) => workflow.name === name,
    );
    return workflows.length === 1 && workflows[0]?.state === "success";
  });
}

async function proof(
  client: WoodpeckerClient,
  tip: string,
  landedAt: number,
  signal: AbortSignal,
): Promise<MergeMainPipeline & MainTimings> {
  const { exact, newer, truncated } = await findRuns(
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
  const identity = { id: selected.number, url: selected.url };
  if (result.status !== "success") return { ...links, ...identity, ...result };
  let mainWorkflows: MainTimings["mainWorkflows"];
  for (const run of exact) {
    const detail = await client.pipeline(run.number, signal);
    if (
      !mainPush(detail) ||
      detail.commit !== tip ||
      detail.status !== run.status ||
      detail.attempt !== run.attempt
    )
      return {
        ...links,
        status: "ambiguous",
        reason:
          "Main pipeline identity or attempt changed while collecting evidence",
      };
    if (run.number === selected.number) {
      mainWorkflows = detail.workflows
        .filter(({ name }) => name === "verify" || name === "delivery-publish")
        .map(({ name, state, startedAt, finishedAt }) => ({
          name,
          state,
          startedAt,
          finishedAt,
        }));
      if (!registered(detail) || detail.finishedAt === undefined)
        return {
          ...links,
          ...identity,
          mainWorkflows,
          status: "failed",
          reason:
            "Missing successful verify or delivery-publish workflow on the exact push",
        };
    } else if (
      detail.workflows.some(
        (workflow) =>
          workflow.startedAt !== undefined || workflow.state === "success",
      ) ||
      detail.startedAt !== undefined
    ) {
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
  const client = new WoodpeckerClient({
    baseUrl: "https://woodpecker.sjer.red",
    repoId: 1,
    token,
    fetch: (url, init) =>
      (input.request ?? fetch)(String(url), { ...init, redirect: "error" }),
  });
  let observation: MergeMainPipeline & MainTimings;
  try {
    observation = await proof(
      client,
      tip,
      landedAt,
      AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    );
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
