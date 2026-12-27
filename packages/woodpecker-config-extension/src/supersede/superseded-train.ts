import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import { z } from "zod";
import type { Pipeline } from "#src/schemas.ts";
import type { WoodpeckerApiOptions } from "#src/woodpecker-api.ts";
import {
  ActiveMainSummarySchema,
  createWoodpeckerClient,
  type ActiveMainSummary,
} from "./clients.ts";

const MERGE_TRAIN_REF_RE =
  /^refs\/heads\/merge-train\/(MT-[1-9]\d{0,15})-a[1-9]\d{0,9}$/u;

export function mergeTrainIdFromRef(ref: string): string | undefined {
  return MERGE_TRAIN_REF_RE.exec(ref)?.[1];
}

type CurrentTrainPipeline = Pick<Pipeline, "number" | "ref" | "event">;

function isSupersededTrainCandidate(
  entry: ActiveMainSummary,
  currentNumber: number,
  trainId: string,
): boolean {
  return (
    entry.number < currentNumber &&
    entry.event === "push" &&
    mergeTrainIdFromRef(entry.ref) === trainId &&
    ["pending", "running"].includes(entry.status)
  );
}

async function collectTrainStatus(input: {
  api: ReturnType<typeof createWoodpeckerClient>;
  prefix: string;
  status: string;
  currentNumber: number;
  trainId: string;
  found: Map<number, ActiveMainSummary>;
}): Promise<void> {
  const { api, prefix, status, currentNumber, trainId, found } = input;
  for (let page = 1; page <= 5; page++) {
    const query = new URLSearchParams({
      event: "push",
      status,
      perPage: "50",
      page: page.toString(),
    });
    const listed = z
      .array(ActiveMainSummarySchema)
      .parse(await api.json(`${prefix}?${query.toString()}`));
    for (const entry of listed) {
      if (isSupersededTrainCandidate(entry, currentNumber, trainId)) {
        found.set(entry.number, entry);
      }
    }
    if (listed.length < 50) return;
  }
  console.warn(
    `Merge train supersession reached bounded scan limit for ${trainId} (${status}); proceeding with collected candidates`,
  );
}

async function listTrainCandidates(
  api: ReturnType<typeof createWoodpeckerClient>,
  prefix: string,
  currentNumber: number,
  trainId: string,
): Promise<ActiveMainSummary[]> {
  const found = new Map<number, ActiveMainSummary>();
  for (const status of ["running", "pending"]) {
    await collectTrainStatus({
      api,
      prefix,
      status,
      currentNumber,
      trainId,
      found,
    });
  }
  return [...found.values()].toSorted((a, b) => a.number - b.number);
}

async function cancelTrainCandidate(
  api: ReturnType<typeof createWoodpeckerClient>,
  prefix: string,
  candidate: ActiveMainSummary,
  trainId: string,
): Promise<boolean> {
  const path = `${prefix}/${candidate.number.toString()}`;
  const fresh = ActiveMainSummarySchema.parse(await api.json(path));
  if (
    fresh.number !== candidate.number ||
    fresh.event !== "push" ||
    mergeTrainIdFromRef(fresh.ref) !== trainId
  ) {
    throw new Error(
      "Merge train supersession identity changed during revalidation",
    );
  }
  if (!["pending", "running"].includes(fresh.status)) return false;
  try {
    await api.request(`${path}/cancel`, "POST");
    return true;
  } catch (error) {
    const after = ActiveMainSummarySchema.parse(await api.json(path));
    if (
      after.number !== fresh.number ||
      after.ref !== fresh.ref ||
      ["pending", "running"].includes(after.status)
    ) {
      throw error;
    }
    return false;
  }
}

/**
 * Cancels older active pipelines for the same Merge Train ID (`MT-<n>`) across
 * lease-retry force-pushes on the same attempt branch or newer attempt branches
 * (`MT-<n>-a1` -> `MT-<n>-a2`), preventing orphaned train runs from consuming
 * runner capacity.
 */
export async function cancelSupersededTrain(
  repoId: number,
  current: CurrentTrainPipeline,
  options: WoodpeckerApiOptions,
): Promise<number[]> {
  const trainId = mergeTrainIdFromRef(current.ref);
  if (trainId === undefined || current.number < 1 || current.event !== "push") {
    return [];
  }
  const api = createWoodpeckerClient(options);
  const prefix = `/api/repos/${repoId.toString()}/pipelines`;
  const candidates = await listTrainCandidates(
    api,
    prefix,
    current.number,
    trainId,
  );
  const canceled: number[] = [];
  const failures: unknown[] = [];
  for (const candidate of candidates) {
    try {
      if (await cancelTrainCandidate(api, prefix, candidate, trainId)) {
        canceled.push(candidate.number);
      }
    } catch (error) {
      failures.push(error);
    }
  }
  if (canceled.length > 0) {
    process.stdout.write(
      `${JSON.stringify({
        component: "superseded-train",
        trainId,
        currentPipeline: current.number,
        canceledPipelines: canceled,
      })}\n`,
    );
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      "Merge train supersession failed for one or more candidates",
    );
  }
  return canceled;
}

export async function cleanupSupersededTrain(
  cancel:
    | ((repoId: number, pipeline: Pipeline) => Promise<unknown>)
    | undefined,
  repoId: number,
  pipeline: Pipeline,
): Promise<void> {
  if (
    pipeline.event !== "push" ||
    mergeTrainIdFromRef(pipeline.ref) === undefined
  ) {
    return;
  }
  try {
    await cancel?.(repoId, pipeline);
  } catch (error) {
    reportRepeatingFailure("train_supersession_cleanup_failed", error, {
      operation: "supersede-train",
      repoId,
      pipeline: pipeline.number,
    });
  }
}
