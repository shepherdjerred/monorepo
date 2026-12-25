import type { HealthStatus } from "#lib/github/types.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";

/** Unknown upstream states are contract errors, never success. */
export function workflowStatus(state: string): HealthStatus {
  switch (state.toLowerCase()) {
    case "success":
      return "HEALTHY";
    case "failure":
    case "error":
    case "killed":
    case "canceled":
    case "declined":
    case "skipped":
    case "blocked":
      return "UNHEALTHY";
    case "created":
    case "pending":
    case "running":
    case "started":
    case "waiting":
    case "waiting_on_deps":
      return "PENDING";
    default:
      throw new Error(`Unknown Woodpecker pipeline status: ${state}`);
  }
}

export function isFailure(state: string): boolean {
  return ["failure", "error", "killed", "canceled", "declined"].includes(
    state.toLowerCase(),
  );
}

const failedState = (state: string) => state === "failure" || state === "error";

/**
 * A cancellation Woodpecker recorded as a failure: every failed workflow ended
 * with "context canceled" and none of their steps failed.
 */
export function isCanceledPipeline(
  pipeline: Pick<WoodpeckerPipeline, "status" | "workflows">,
): boolean {
  if (!failedState(pipeline.status)) return false;
  const workflows = pipeline.workflows.filter((workflow) =>
    failedState(workflow.state),
  );
  return (
    workflows.length > 0 &&
    workflows.every(
      (workflow) =>
        workflow.error === "context canceled" &&
        !(workflow.children ?? []).some((step) => failedState(step.state)),
    )
  );
}
