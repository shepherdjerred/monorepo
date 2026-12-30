import { mergeMainCoverage } from "@shepherdjerred/ops-clients/merge/main-coverage.ts";
import type {
  WoodpeckerClient,
  WoodpeckerPipelineSummary,
} from "@shepherdjerred/ops-clients/woodpecker.ts";
import type {
  MergeMainPipeline,
  MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  mergeMainProof,
  type AncestorChecker,
  type MainTimings,
} from "@shepherdjerred/ops-model/merge/main-proof.ts";

const HOUR = 3_600_000;
const PROOF_TIMEOUT = 4 * HOUR;
const MAX_LINKS = 100;

type ProofRequest = {
  commits: string[];
  landedAt: string;
  token: string;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  isAncestor?: AncestorChecker;
};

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
      !mergeMainCoverage.mainPush(detail) ||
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
      mainWorkflows = mergeMainProof.extractMainWorkflows(detail);
      if (
        !mergeMainCoverage.registered(detail) ||
        detail.finishedAt === undefined
      ) {
        return mergeMainCoverage.resolveFailedProof({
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
    } else if (mergeMainProof.duplicateStarted(detail)) {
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
  const { exact, newer, laterGreens, truncated } =
    await mergeMainCoverage.findMainRuns(client, tip, landedAt, signal);
  const links = {
    urls: exact.slice(0, MAX_LINKS).map((run) => run.url),
    duplicateCount: Math.max(0, exact.length - 1),
  };
  if (truncated || exact.length > MAX_LINKS) {
    return {
      ...links,
      status: "ambiguous",
      reason:
        "Main push history exceeds the scan page limit. Inspect Woodpecker directly.",
    };
  }
  const { selected, ...result } = mergeMainProof.verdict(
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
    return result.status === "failed"
      ? mergeMainCoverage.resolveFailedProof({
          failedProof: baseProof,
          failedPipelineId: selected.number,
          client,
          tip,
          laterGreens,
          isAncestor,
          signal,
        })
      : baseProof;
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
  const client = mergeMainCoverage.createWoodpeckerClient(token, input.request);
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
