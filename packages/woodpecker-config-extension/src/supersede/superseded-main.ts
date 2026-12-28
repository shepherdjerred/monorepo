import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import type { FetchLike } from "#src/http.ts";
import type { Pipeline } from "#src/schemas.ts";
import type { WoodpeckerApiOptions } from "#src/woodpecker-api.ts";
import {
  ActiveMainDetailSchema,
  createWoodpeckerClient,
  hasUnseenRecentMainPush,
  isCurrentStrictlyAhead,
  listActiveCandidates,
  loadActiveDetails,
  type ActiveMainDetail,
} from "./clients.ts";
import { holdsImagesLock, isPublishing } from "./publication.ts";

export type KeptPipelineReason = "publishing" | "oldest-running" | "not-ahead";

export type KeptPipeline = {
  readonly number: number;
  readonly reason: KeptPipelineReason;
};

export type SupersededMainLog = {
  readonly component: "superseded-main";
  readonly currentPipeline: number;
  readonly canceledPipelines: readonly number[];
  readonly keptPipelines: readonly KeptPipeline[];
};

/**
 * Rapid merge-train landings push P1..PK onto `main` over ~15-60s. Allowing
 * pre-publication running pipelines within this age window to be canceled lets
 * only the final train commit `PK` run `main` CI + Delivery, while still
 * protecting older running pipelines (>120s) for forward progress.
 */
export const RAPID_MERGE_BURST_WINDOW_SECONDS = 120;

export type CancelSupersededMainInput = {
  readonly repoId: number;
  readonly defaultBranch: string;
  readonly current: Pick<Pipeline, "number" | "commit" | "branch" | "event"> & {
    readonly created?: number | undefined;
  };
  readonly woodpecker: WoodpeckerApiOptions;
  readonly github: {
    readonly repo: string;
    readonly token: string;
    readonly fetchImpl?: FetchLike;
  };
  readonly log?: (event: SupersededMainLog) => void;
  readonly onRecentCreated?: (() => void) | undefined;
};

function isWithinRapidMergeBurst(
  currentCreated: number | null | undefined,
  candidateCreated: number | null | undefined,
): boolean {
  if (
    currentCreated == null ||
    candidateCreated == null ||
    currentCreated <= 0 ||
    candidateCreated <= 0
  ) {
    return false;
  }
  const ageSeconds = currentCreated - candidateCreated;
  return ageSeconds >= 0 && ageSeconds <= RAPID_MERGE_BURST_WINDOW_SECONDS;
}

async function revalidateAndCancel(input: {
  api: ReturnType<typeof createWoodpeckerClient>;
  prefix: string;
  candidate: ActiveMainDetail;
  defaultBranch: string;
  needProtectedRunner: boolean;
  lockHeld: boolean;
  currentCreated: number | undefined;
}): Promise<"canceled" | "settled" | KeptPipelineReason> {
  const {
    api,
    prefix,
    candidate,
    defaultBranch,
    needProtectedRunner,
    lockHeld,
    currentCreated,
  } = input;
  const path = `${prefix}/${candidate.number.toString()}`;
  const fresh = ActiveMainDetailSchema.parse(await api.json(path));
  if (
    fresh.number !== candidate.number ||
    fresh.event !== "push" ||
    fresh.branch !== defaultBranch ||
    fresh.commit !== candidate.commit
  ) {
    throw new Error("Main supersession identity changed during revalidation");
  }
  if (!["pending", "running"].includes(fresh.status)) return "settled";
  if (isPublishing(fresh.workflows, lockHeld)) return "publishing";
  if (
    needProtectedRunner &&
    fresh.status === "running" &&
    !isWithinRapidMergeBurst(currentCreated, fresh.created ?? candidate.created)
  ) {
    return "oldest-running";
  }
  try {
    await api.request(`${path}/cancel`, "POST");
    return "canceled";
  } catch (error) {
    const after = ActiveMainDetailSchema.parse(await api.json(path));
    if (
      after.number !== fresh.number ||
      after.commit !== fresh.commit ||
      ["pending", "running"].includes(after.status)
    ) {
      throw error;
    }
    return "settled";
  }
}

function partitionCandidates(
  details: readonly ActiveMainDetail[],
  currentCreated: number | undefined,
  lockHeld: boolean,
) {
  const keptPipelines: KeptPipeline[] = [];
  const cancelable: ActiveMainDetail[] = [];
  for (const detail of details) {
    if (isPublishing(detail.workflows, lockHeld)) {
      keptPipelines.push({ number: detail.number, reason: "publishing" });
    } else {
      cancelable.push(detail);
    }
  }
  let protectedProgressCount = keptPipelines.length;
  if (protectedProgressCount === 0) {
    const oldestRunning = cancelable.find(
      (detail) => detail.status === "running",
    );
    if (
      oldestRunning !== undefined &&
      !isWithinRapidMergeBurst(currentCreated, oldestRunning.created)
    ) {
      keptPipelines.push({
        number: oldestRunning.number,
        reason: "oldest-running",
      });
      protectedProgressCount = 1;
    }
  }
  const keptNumbers = new Set(keptPipelines.map((entry) => entry.number));
  return {
    keptPipelines,
    protectedProgressCount,
    remaining: cancelable.filter((detail) => !keptNumbers.has(detail.number)),
  };
}

async function notifyIfUnseen(input: {
  readonly api: ReturnType<typeof createWoodpeckerClient>;
  readonly prefix: string;
  readonly details: readonly ActiveMainDetail[];
  readonly current: CancelSupersededMainInput["current"];
  readonly defaultBranch: string;
  readonly onRecentCreated: (() => void) | undefined;
}): Promise<void> {
  if (input.onRecentCreated === undefined) return;
  const hasRecent = await hasUnseenRecentMainPush({
    api: input.api,
    prefix: input.prefix,
    seen: new Set(input.details.map((detail) => detail.number)),
    currentNumber: input.current.number,
    currentCreated: input.current.created,
    defaultBranch: input.defaultBranch,
    maxAgeSeconds: RAPID_MERGE_BURST_WINDOW_SECONDS,
  });
  if (hasRecent) input.onRecentCreated();
}

/**
 * Coalesces older `push main` runs while preserving forward progress: cancels a
 * pipeline that started a post-`verify` publication workflow only when it is an
 * image waiter behind another run's `images`, and keeps the oldest `running`
 * pipeline when zero active runs are publishing.
 */
export async function cancelSupersededMain(
  input: CancelSupersededMainInput,
): Promise<SupersededMainLog> {
  const { repoId, defaultBranch, current, woodpecker, github } = input;
  const emitLog =
    input.log ??
    ((entry: SupersededMainLog) => {
      process.stdout.write(`${JSON.stringify(entry)}\n`);
    });
  if (
    current.number < 1 ||
    current.event !== "push" ||
    current.branch !== defaultBranch
  ) {
    return {
      component: "superseded-main",
      currentPipeline: current.number,
      canceledPipelines: [],
      keptPipelines: [],
    };
  }
  const api = createWoodpeckerClient(woodpecker);
  const prefix = `/api/repos/${repoId.toString()}/pipelines`;
  const summaries = await listActiveCandidates(
    api,
    prefix,
    current.number,
    defaultBranch,
  );
  const details = await loadActiveDetails(api, prefix, summaries);
  const lockHeld = details.some((detail) => holdsImagesLock(detail.workflows));
  const partitioned = partitionCandidates(details, current.created, lockHeld);
  const keptPipelines = [...partitioned.keptPipelines];
  let protectedProgressCount = partitioned.protectedProgressCount;
  const canceledPipelines: number[] = [];

  for (const candidate of partitioned.remaining) {
    const ahead = await isCurrentStrictlyAhead(
      github,
      candidate.commit,
      current.commit,
    );
    if (!ahead) {
      keptPipelines.push({ number: candidate.number, reason: "not-ahead" });
      continue;
    }
    let outcome: Awaited<ReturnType<typeof revalidateAndCancel>>;
    try {
      outcome = await revalidateAndCancel({
        api,
        prefix,
        candidate,
        defaultBranch,
        needProtectedRunner: protectedProgressCount === 0,
        lockHeld,
        currentCreated: current.created,
      });
    } catch (error) {
      reportRepeatingFailure("main_supersession_candidate_failed", error, {
        operation: "supersede-main-candidate",
        pipeline: candidate.number,
      });
      continue;
    }
    if (outcome === "canceled") {
      canceledPipelines.push(candidate.number);
    } else if (outcome !== "settled") {
      keptPipelines.push({ number: candidate.number, reason: outcome });
      if (outcome === "publishing" || outcome === "oldest-running") {
        protectedProgressCount += 1;
      }
    }
  }

  const result: SupersededMainLog = {
    component: "superseded-main",
    currentPipeline: current.number,
    canceledPipelines,
    keptPipelines: keptPipelines.toSorted((a, b) => a.number - b.number),
  };
  emitLog(result);
  await notifyIfUnseen({
    api,
    prefix,
    details,
    current,
    defaultBranch,
    onRecentCreated: input.onRecentCreated,
  });
  return result;
}

export async function cleanupSupersededMain(input: {
  readonly repoId: number;
  readonly pipeline: Pipeline;
  readonly defaultBranch: string;
  readonly enabled?: (() => Promise<boolean>) | undefined;
  readonly cancel?:
    | ((
        repoId: number,
        pipeline: Pipeline,
        defaultBranch: string,
      ) => Promise<unknown>)
    | undefined;
}): Promise<void> {
  const { repoId, pipeline, defaultBranch, enabled, cancel } = input;
  if (pipeline.event !== "push" || pipeline.branch !== defaultBranch) return;
  try {
    if ((await enabled?.()) !== true) return;
    await cancel?.(repoId, pipeline, defaultBranch);
  } catch (error) {
    reportRepeatingFailure("main_supersession_cleanup_failed", error, {
      operation: "supersede-main",
      repoId,
      pipeline: pipeline.number,
    });
  }
}
