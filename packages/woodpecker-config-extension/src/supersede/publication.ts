import type { z } from "zod";
import type { CiImages } from "#src/images.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import type { WorkflowStateSchema } from "./clients.ts";

/** Which `main` workflows publish, and what an older run's states allow. */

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

const RUNNING_WORKFLOW_STATES = new Set(["running", "started"]);

const FAILED_WORKFLOW_STATES = new Set([
  "failure",
  "error",
  "killed",
  "canceled",
  "declined",
]);

type WorkflowState = z.infer<typeof WorkflowStateSchema>;

/** A workflow this graph does not know counts as publication. */
function isPublicationWorkflow(name: string): boolean {
  return (
    WORKFLOW_PARTITION.publication.has(name) ||
    !WORKFLOW_PARTITION.prePublication.has(name)
  );
}

function isRunning(workflow: WorkflowState): boolean {
  return RUNNING_WORKFLOW_STATES.has(workflow.state.toLowerCase());
}

export function hasStartedPublicationWorkflow(
  workflows: readonly WorkflowState[],
): boolean {
  return workflows.some(
    (workflow) =>
      isPublicationWorkflow(workflow.name) &&
      ((workflow.started ?? 0) > 0 ||
        STARTED_WORKFLOW_STATES.has(workflow.state.toLowerCase())),
  );
}

/**
 * Passed `verify` and has not started `images`, with nothing failed and no
 * publication workflow mid-write. A browser suite may still be running: the
 * newer commit diffs from the last green main, so it runs that suite again.
 */
export function isImageWaiter(workflows: readonly WorkflowState[]): boolean {
  const images = workflows.find((workflow) => workflow.name === "images");
  return (
    images?.state.toLowerCase() === "pending" &&
    (images.started ?? 0) === 0 &&
    workflows.some(
      (workflow) =>
        workflow.name === "verify" &&
        workflow.state.toLowerCase() === "success",
    ) &&
    workflows.every(
      (workflow) =>
        !FAILED_WORKFLOW_STATES.has(workflow.state.toLowerCase()) &&
        !(isPublicationWorkflow(workflow.name) && isRunning(workflow)),
    )
  );
}

/** `images` runs one at a time, so a running one holds the lock. */
export function holdsImagesLock(workflows: readonly WorkflowState[]): boolean {
  return workflows.some(
    (workflow) => workflow.name === "images" && isRunning(workflow),
  );
}

/**
 * Publication protects a pipeline, except a waiter behind another lock holder:
 * the newer commit publishes everything it would have.
 */
export function isPublishing(
  workflows: readonly WorkflowState[],
  lockHeld: boolean,
): boolean {
  return (
    hasStartedPublicationWorkflow(workflows) &&
    !(lockHeld && isImageWaiter(workflows))
  );
}
