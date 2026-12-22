import type { MainStatus } from "#lib/ci/main.ts";
import { failedWorkflows } from "#lib/ci/main/pipeline.ts";
import { workflowStatus } from "#lib/ci/status.ts";

/**
 * Default-branch post-`verify` publication and release workflows whose
 * execution does not block landing the next Merge Train once `main`
 * verification passes. Any workflow outside this set is treated as a
 * verification gate that must succeed before landing. Any failure in any
 * workflow (including publication) still turns `main.state === "red"` and
 * immediately halts routine landings.
 */
const MAIN_PUBLICATION_WORKFLOWS = new Set([
  "catalog-reconcile",
  "ci-images-register",
  "delivery-publish",
  "helm-push",
  "image-os-vulnerability-scan",
  "images",
  "npm-package-archives",
  "publish",
  "release-please",
  "scout-site-archives",
  "sites",
  "tofu-archives",
]);

const STARTED_PUBLICATION_STATES = new Set(["running", "started", "success"]);

function isMainPublicationWorkflow(name: string): boolean {
  return MAIN_PUBLICATION_WORKFLOWS.has(name) || name.endsWith("-refresh");
}

export type MainLandingGate =
  | { readonly ready: true }
  | { readonly ready: false; readonly reason: string };

/**
 * Allow a verified Merge Train to land as soon as `main`'s verification
 * workflows (`verify`, `playwright-e2e`, `playwright-media-e2e`, `docker-e2e`,
 * `alert-dashboard-sqlite`, and any other non-publication workflows) have
 * passed on `main.headSha` and publication has started — without waiting
 * 10–18 minutes for post-verify image builds, site deploys, and Delivery
 * registration to finish.
 */
export function mainVerificationReady(main: MainStatus): MainLandingGate {
  if (main.state === "green") return { ready: true };
  if (main.state !== "pending") {
    return {
      ready: false,
      reason: `Main is ${main.state}. Holding Merge Train landing until main recovers.`,
    };
  }
  const latest = main.latest;
  if (latest === null || latest.commit !== main.headSha) {
    return {
      ready: false,
      reason:
        "Main verification pipeline has not started for current main head; holding Merge Train landing.",
    };
  }
  if (failedWorkflows(latest)) {
    return {
      ready: false,
      reason: `Main pipeline #${String(latest.number)} has a failed workflow; holding Merge Train landing.`,
    };
  }
  const verify = latest.workflows.find(
    (workflow) => workflow.name === "verify",
  );
  if (verify === undefined || workflowStatus(verify.state) !== "HEALTHY") {
    return {
      ready: false,
      reason: `Main verify workflow is ${verify?.state ?? "pending"} (#${String(latest.number)}); holding Merge Train landing until main tests pass.`,
    };
  }
  const pendingVerification = latest.workflows.filter(
    (workflow) =>
      !isMainPublicationWorkflow(workflow.name) &&
      workflowStatus(workflow.state) !== "HEALTHY",
  );
  if (pendingVerification.length > 0) {
    const waiting = pendingVerification
      .map((workflow) => `${workflow.name} (${workflow.state})`)
      .slice(0, 5)
      .join(", ");
    return {
      ready: false,
      reason: `Main verification is still running (${waiting}) on #${String(latest.number)}; holding Merge Train landing until main tests pass.`,
    };
  }
  const publicationWorkflows = latest.workflows.filter((workflow) =>
    isMainPublicationWorkflow(workflow.name),
  );
  const publicationStarted =
    publicationWorkflows.length === 0 ||
    publicationWorkflows.some(
      (workflow) =>
        (workflow.started ?? 0) > 0 ||
        STARTED_PUBLICATION_STATES.has(workflow.state.toLowerCase()),
    );
  if (!publicationStarted) {
    return {
      ready: false,
      reason: `Main verification passed on #${String(latest.number)}; waiting for publication handoff before landing.`,
    };
  }
  return { ready: true };
}
