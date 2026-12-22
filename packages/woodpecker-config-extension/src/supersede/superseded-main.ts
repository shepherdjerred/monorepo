import type { z } from "zod";
import type { FetchLike } from "#src/http.ts";
import type { CiImages } from "#src/images.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import type { Pipeline } from "#src/schemas.ts";
import type { WoodpeckerApiOptions } from "#src/woodpecker-api.ts";
import {
  ActiveMainDetailSchema,
  createWoodpeckerClient,
  hasRecentCreatedMainPush,
  isCurrentStrictlyAhead,
  listActiveCandidates,
  loadActiveDetails,
  type ActiveMainDetail,
  type WorkflowStateSchema,
} from "./clients.ts";

const PLACEHOLDER_DIGEST = `sha256:${"0".repeat(64)}`;

const PLACEHOLDER_IMAGES: CiImages = {
  base: `docker.io/shepherdjerred/ci-base@${PLACEHOLDER_DIGEST}`,
  playwright: `docker.io/shepherdjerred/ci-playwright@${PLACEHOLDER_DIGEST}`,
  catalog: {
    "aquasec/trivy": "aquasec/trivy:0",
    "semgrep/semgrep": "semgrep/semgrep:0",
    "texlive/texlive": "texlive/texlive:0",
    "grafana/tempo": "grafana/tempo:0",
    "mikefarah/yq": "mikefarah/yq:0",
    "pgsty/silo": "pgsty/silo:0",
    "plexinc/pms-docker": "plexinc/pms-docker:0",
  },
};

function dependsOnVerify(
  key: string,
  stepByKey: ReadonlyMap<string, CiStep>,
  seen = new Set<string>(),
): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  const step = stepByKey.get(key);
  for (const dependency of step?.dependsOn ?? []) {
    if (
      dependency === "verify" ||
      dependsOnVerify(dependency, stepByKey, seen)
    ) {
      return true;
    }
  }
  return false;
}

function buildWorkflowPartition() {
  const publication = new Set<string>();
  const prePublication = new Set<string>();
  const steps = buildPipelineSteps({
    deliveryPublication: true,
    images: PLACEHOLDER_IMAGES,
    changedBase: "",
    imageReleaseBase: "",
  });
  const stepByKey = new Map(steps.map((step) => [step.key, step]));
  for (const step of steps) {
    if (
      step.defaultBranchOnly === true &&
      dependsOnVerify(step.key, stepByKey)
    ) {
      publication.add(step.key);
    } else {
      prePublication.add(step.key);
    }
  }
  return { publication, prePublication };
}

const WORKFLOW_PARTITION = buildWorkflowPartition();

export function publicationWorkflowKeys(): ReadonlySet<string> {
  return WORKFLOW_PARTITION.publication;
}

const STARTED_WORKFLOW_STATES = new Set([
  "running",
  "started",
  "success",
  "failure",
  "error",
]);

export function hasStartedPublicationWorkflow(
  workflows: readonly z.infer<typeof WorkflowStateSchema>[],
): boolean {
  return workflows.some((workflow) => {
    const isPublication =
      WORKFLOW_PARTITION.publication.has(workflow.name) ||
      !WORKFLOW_PARTITION.prePublication.has(workflow.name);
    return (
      isPublication &&
      ((workflow.started ?? 0) > 0 ||
        STARTED_WORKFLOW_STATES.has(workflow.state.toLowerCase()))
    );
  });
}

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
  currentCreated: number | undefined;
}): Promise<"canceled" | "settled" | KeptPipelineReason> {
  const {
    api,
    prefix,
    candidate,
    defaultBranch,
    needProtectedRunner,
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
  if (hasStartedPublicationWorkflow(fresh.workflows)) return "publishing";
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
) {
  const keptPipelines: KeptPipeline[] = [];
  const cancelable: ActiveMainDetail[] = [];
  for (const detail of details) {
    if (hasStartedPublicationWorkflow(detail.workflows)) {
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

async function notifyIfRecentCreated(input: {
  readonly api: ReturnType<typeof createWoodpeckerClient>;
  readonly prefix: string;
  readonly current: CancelSupersededMainInput["current"];
  readonly defaultBranch: string;
  readonly onRecentCreated: (() => void) | undefined;
}): Promise<void> {
  if (input.onRecentCreated === undefined) return;
  const hasRecent = await hasRecentCreatedMainPush({
    api: input.api,
    prefix: input.prefix,
    currentNumber: input.current.number,
    currentCreated: input.current.created,
    defaultBranch: input.defaultBranch,
    maxAgeSeconds: RAPID_MERGE_BURST_WINDOW_SECONDS,
  });
  if (hasRecent) input.onRecentCreated();
}

/**
 * Coalesces pre-publication `push main` runs while preserving forward progress:
 * never cancels a pipeline that started any post-`verify` default-branch
 * publication workflow, and keeps the oldest `running` pipeline when zero
 * active runs are publishing.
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
  const partitioned = partitionCandidates(details, current.created);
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
        currentCreated: current.created,
      });
    } catch (error) {
      console.warn(
        `Main supersession skipped pipeline #${candidate.number.toString()}: ${error instanceof Error ? error.message : String(error)}`,
      );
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
  await notifyIfRecentCreated({
    api,
    prefix,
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
    console.warn(
      `Main supersession cleanup failed; preserving current pipeline: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
