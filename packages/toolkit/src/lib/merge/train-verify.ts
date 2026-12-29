import {
  trainBranchName,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { MainStatus } from "#lib/ci/main.ts";
import { z } from "zod";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { publicationOnlyFailure } from "./train-main-gate.ts";

const PipelineWarnings = z.array(z.object({ is_warning: z.literal(true) }));
const CompletionFailure = z.tuple([
  z.object({
    name: z.literal("ci-complete"),
    type: z.literal("commands"),
    state: z.literal("failure"),
    exit_code: z.literal(1),
    error: z.literal("").optional(),
  }),
]);

const MAX_INFRA_RETRY_ATTEMPTS = 3;

function isConfigError(pipeline: WoodpeckerPipeline): boolean {
  return pipeline.status === "error" && pipeline.workflows.length === 0;
}

export function interruptedTrain(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  currentMain: string,
) {
  const configError = isConfigError(pipeline);
  const interrupted =
    ["killed", "canceled"].includes(pipeline.status) &&
    !pipeline.workflows.some(
      (w) => w.state === "failure" || w.state === "error",
    );
  const retry =
    configError || interrupted
      ? infraRetry(
          work,
          pipeline,
          currentMain,
          `ended with transient status ${pipeline.status} before any workflow failed`,
        )
      : null;
  return { retry, configError };
}

/** All infrastructure interruptions share one budget across ejections. */
function infraRetry(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  currentMain: string,
  cause: string,
): MergeTrainOutcome | null {
  // Ejecting also raises `attempt`, so a Hub that ejects counts these apart.
  const separate = work.ejectEnabled === true;
  const attempt = separate ? (work.infraRetries ?? 0) + 1 : work.attempt;
  if (attempt >= MAX_INFRA_RETRY_ATTEMPTS) return null;
  return {
    kind: "stale-base",
    newBaseSha: currentMain,
    ...(separate ? { infraRetry: true } : {}),
    ...(isConfigError(pipeline) ? { configError: true } : {}),
    reason: `Merge Train CI #${String(pipeline.number)} ${cause}; re-assembling automatically (attempt ${String(attempt + 1)}/${String(MAX_INFRA_RETRY_ATTEMPTS)}).`,
  };
}

// After an agent restarts Woodpecker can try to create its own workspace
// again. Only the backend workflow error identifies this collision. A killed
// pipeline alone is ambiguous because we also cancel after an early failure.
const WORKSPACE_COLLISION =
  /^persistentvolumeclaims "wp-[0-7][0-9a-hjkmnp-tv-z]{25}-0-default" already exists$/;

type Workflow = WoodpeckerPipeline["workflows"][number];
type Step = NonNullable<Workflow["children"]>[number];

function cleanAlongsideClone(
  workflow: Workflow,
  step: Step,
  killed: boolean,
): boolean {
  if (step.exit_code !== 0) return false;
  if (killed && workflow.state === "killed" && step.state === "killed")
    return step.error === "Canceled";
  if ((step.error ?? "") !== "") return false;
  if (workflow.state === "skipped")
    return step.state === "skipped" || (killed && step.state === "canceled");
  if (step.state === "success" || step.state === "skipped") return true;
  return LIVE_WORK.has(workflow.state) && LIVE_WORK.has(step.state);
}

function onlyCloneFailed(
  pipeline: WoodpeckerPipeline,
  failed: Workflow,
  clone: Step,
): boolean {
  const killed = pipeline.status === "killed";
  return pipeline.workflows.every((workflow) => {
    if (workflow.name === "ci-complete" && workflow.state === "success")
      return false;
    if (pipeline.status === "failure" && downstreamCompletion(workflow, failed))
      return true;
    if (
      workflow !== failed &&
      workflow.state !== "success" &&
      workflow.state !== "skipped" &&
      !(killed && workflow.state === "killed") &&
      !(pipeline.status === "running" && LIVE_WORK.has(workflow.state))
    )
      return false;
    return (workflow.children ?? []).every(
      (step) => step === clone || cleanAlongsideClone(workflow, step, killed),
    );
  });
}

/** Require the provider's container identity on the sole checkout failure. */
function checkoutOomStep(pipeline: WoodpeckerPipeline): string | null {
  const failed = pipeline.workflows.find(
    (w) => w.state === "failure" && w.name !== "ci-complete",
  );
  const clone = failed?.children?.find((s) => s.state === "failure");
  if (
    failed === undefined ||
    clone?.name !== "clone" ||
    clone.type !== "clone" ||
    clone.exit_code !== 137 ||
    clone.uuid === undefined ||
    !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u.test(clone.uuid) ||
    clone.error !== `uuid=${clone.uuid}: received oom kill` ||
    !onlyCloneFailed(pipeline, failed, clone)
  )
    return null;
  return clone.uuid;
}

function originalTrainPush(work: MergeTrainWork, pipeline: WoodpeckerPipeline) {
  return (
    pipeline.event === "push" &&
    work.branchName === trainBranchName(work.id, work.attempt) &&
    pipeline.branch === work.branchName &&
    pipeline.ref === `refs/heads/${work.branchName}` &&
    pipeline.commit === work.trainSha &&
    unambiguousRun(pipeline)
  );
}

export function checkoutOomRetry(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  currentMain: string,
) {
  if (
    work.incidentId !== undefined ||
    !originalTrainPush(work, pipeline) ||
    !["running", "failure", "killed"].includes(pipeline.status) ||
    (pipeline.status === "running" && (pipeline.finished ?? 0) !== 0)
  )
    return null;
  const uuid = checkoutOomStep(pipeline);
  if (uuid === null) return null;
  const retry = infraRetry(
    work,
    pipeline,
    currentMain,
    "ran out of memory during checkout",
  );
  return retry === null ? null : { uuid, retry };
}

export function workspaceCollisionRetry(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  currentMain: string,
): MergeTrainOutcome | null {
  if (!PipelineWarnings.safeParse(pipeline.errors ?? []).success) return null;
  let collision = false;
  for (const workflow of pipeline.workflows) {
    if (
      (workflow.children ?? []).some(
        (step) =>
          step.exit_code !== 0 ||
          step.state === "failure" ||
          step.state === "error" ||
          // After cancellation Woodpecker records this marker on interrupted
          // siblings. Only a separate workflow can prove a claim collision.
          ((step.error ?? "") !== "" &&
            !(
              pipeline.status === "killed" &&
              workflow.state === "killed" &&
              step.state === "killed" &&
              step.error === "Canceled"
            )),
      )
    )
      return null;
    if (workflow.error === "context canceled") continue;
    if (workflow.state !== "failure" && workflow.state !== "error") {
      if ((workflow.error ?? "") !== "") return null;
      continue;
    }
    if (!WORKSPACE_COLLISION.test(workflow.error ?? "")) return null;
    collision = true;
  }
  return collision
    ? infraRetry(
        work,
        pipeline,
        currentMain,
        "could not recreate its workspace claim",
      )
    : null;
}

// ci-complete only reports required statuses. Count its downstream failure
// as part of another failure only in the exact terminal shape.
function downstreamCompletion(workflow: Workflow, failed: Workflow): boolean {
  return (
    workflow.name === "ci-complete" &&
    workflow.state === "failure" &&
    (failed.finished ?? 0) > 0 &&
    (workflow.started ?? 0) >= (failed.finished ?? 0) &&
    CompletionFailure.safeParse(workflow.children).success
  );
}

function attributionReady(work: MergeTrainWork, pipeline: WoodpeckerPipeline) {
  const gate = pipeline.workflows.find((w) => w.name === "train-gates");
  if (gate !== undefined) return gate.state === "success";
  // Only a single PR can intentionally omit the attribution workflow.
  const included = work.members.filter((m) => m.status === "included");
  return included.length === 1 && included[0]?.members.length === 1;
}

function unambiguousRun(pipeline: WoodpeckerPipeline): boolean {
  const { workflows } = pipeline;
  return (
    (pipeline.rerun_count ?? 0) === 0 &&
    PipelineWarnings.safeParse(pipeline.errors ?? []).success &&
    new Set(workflows.map((w) => w.name)).size === workflows.length &&
    workflows.every((w) => (w.error ?? "") === "")
  );
}

function failedVerifyCommand(workflow: Workflow): boolean {
  const failed = workflow.children?.filter(
    (s) => s.state !== "success" || s.exit_code !== 0 || (s.error ?? "") !== "",
  );
  const step = failed?.[0];
  return (
    workflow.state === "failure" &&
    failed?.length === 1 &&
    step?.name === "verify" &&
    step.type === "commands" &&
    step.state === "failure" &&
    (step.error ?? "") === "" &&
    (step.exit_code === 1 || step.exit_code === 2)
  );
}

/** Preserve the hold for interrupted, partial, or mixed results. */
function failedVerifyOnly(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
): boolean {
  const { workflows } = pipeline;
  const verify = workflows.find((w) => w.name === "verify");
  const complete = workflows.find((w) => w.name === "ci-complete");
  return (
    pipeline.status === "failure" &&
    originalTrainPush(work, pipeline) &&
    attributionReady(work, pipeline) &&
    verify !== undefined &&
    failedVerifyCommand(verify) &&
    complete !== undefined &&
    downstreamCompletion(complete, verify) &&
    workflows.every(
      (w) => w === verify || w === complete || w.state === "success",
    )
  );
}

/** Only for diagnosing a terminal failure. A red main still blocks landing. */
export function canDiagnoseDuringPublication(
  main: MainStatus,
  currentMain: string,
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
): boolean {
  return (
    currentMain === work.baseSha &&
    main.latest?.event === "push" &&
    main.lastVerdict?.event === "push" &&
    unambiguousRun(main.latest) &&
    unambiguousRun(main.lastVerdict) &&
    publicationOnlyFailure(main, currentMain) &&
    failedVerifyOnly(work, pipeline)
  );
}

// Older runs have usually done enough work that the failure evidence is
// worth keeping. Only restart during the first two attempts, even if main
// advances on every run. The age includes time waiting for a worker.
const EARLY_RESTART_SECONDS = 270;
const LIVE_WORK = new Set(["created", "pending", "running"]);

function cleanSiblingRun(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
): boolean {
  if (
    !LIVE_WORK.has(pipeline.status) ||
    pipeline.commit !== work.trainSha ||
    (pipeline.finished ?? 0) !== 0 ||
    !unambiguousRun(pipeline)
  )
    return false;

  const workflows = pipeline.workflows;
  const verify = workflows.find((w) => w.name === "verify");
  const complete = workflows.find((w) => w.name === "ci-complete");
  if (
    verify === undefined ||
    complete?.state !== "pending" ||
    !LIVE_WORK.has(verify.state)
  )
    return false;
  if (!attributionReady(work, pipeline)) return false;

  const clean = (item: { state: string; error?: string | undefined }) =>
    (item.error ?? "") === "" &&
    (LIVE_WORK.has(item.state) || item.state === "success");
  return workflows.every(
    (w) =>
      clean(w) &&
      (w.children ?? []).every((s) => clean(s) && s.exit_code === 0),
  );
}

export function restartAge(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
): number | null {
  const { created } = pipeline;
  if (
    created === undefined ||
    created <= 0 ||
    work.attempt > 2 ||
    work.ejectEnabled !== true ||
    work.incidentId !== undefined ||
    work.flakeRetries !== 0 ||
    (work.infraRetries ?? 0) !== 0 ||
    !Number.isSafeInteger(created)
  )
    return null;

  const age = Math.floor(Date.now() / 1000) - created;
  return age >= 0 &&
    age <= EARLY_RESTART_SECONDS &&
    cleanSiblingRun(work, pipeline)
    ? age
    : null;
}
