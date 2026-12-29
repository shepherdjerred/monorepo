import type { MergeTrainEvidence } from "@shepherdjerred/ops-model/merge-train.ts";
import type { MainStatus } from "#lib/ci/main.ts";
import { failedWorkflows } from "#lib/ci/main/pipeline.ts";
import { isFailure, workflowStatus } from "#lib/ci/status.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";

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

type GateEvidence = NonNullable<MergeTrainEvidence["landingGate"]>;
type MainLandingGate =
  | { readonly ready: true }
  | {
      readonly ready: false;
      readonly reason: string;
      readonly evidence: GateEvidence;
    };

function workflowTime(seconds: number | undefined) {
  if (seconds === undefined || seconds <= 0) return;
  return new Date(seconds * 1000).toISOString();
}

function blocked(
  main: MainStatus,
  blocker: GateEvidence["blocker"],
  reason: string,
  workflows: WoodpeckerPipeline["workflows"],
): MainLandingGate {
  return {
    ready: false,
    reason,
    evidence: {
      blocker,
      headSha: main.headSha,
      ...(main.latest?.commit === main.headSha && main.url !== null
        ? { pipelineUrl: main.url }
        : {}),
      // Keep the diagnostics inside Hub's 24 KB result limit.
      workflows: workflows
        .slice(0, 16)
        .map(({ name, state, started, finished }) => ({
          name,
          state,
          startedAt: workflowTime(started),
          finishedAt: workflowTime(finished),
        })),
    },
  };
}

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
  const latest = main.latest;
  if (main.state !== "pending") {
    return blocked(
      main,
      "main",
      `Main is ${main.state}. Holding Merge Train landing until main recovers.`,
      latest?.commit === main.headSha
        ? latest.workflows.filter((w) => isFailure(w.state))
        : [],
    );
  }
  if (latest === null || latest.commit !== main.headSha) {
    return blocked(
      main,
      "pipeline",
      "Main verification pipeline has not started for current main head; holding Merge Train landing.",
      [],
    );
  }
  if (failedWorkflows(latest)) {
    return blocked(
      main,
      "main",
      `Main pipeline #${String(latest.number)} has a failed workflow; holding Merge Train landing.`,
      latest.workflows.filter((w) => isFailure(w.state)),
    );
  }
  const verify = latest.workflows.find(
    (workflow) => workflow.name === "verify",
  );
  if (verify === undefined || workflowStatus(verify.state) !== "HEALTHY") {
    return blocked(
      main,
      "verification",
      `Main verify workflow is ${verify?.state ?? "pending"} (#${String(latest.number)}); holding Merge Train landing until main tests pass.`,
      verify === undefined ? [] : [verify],
    );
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
    return blocked(
      main,
      "verification",
      `Main verification is still running (${waiting}) on #${String(latest.number)}; holding Merge Train landing until main tests pass.`,
      pendingVerification,
    );
  }
  return publicationGate(main, latest);
}

function publicationGate(
  main: MainStatus,
  latest: WoodpeckerPipeline,
): MainLandingGate {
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
    return blocked(
      main,
      "publication",
      `Main verification passed on #${String(latest.number)}; waiting for publication handoff before landing.`,
      publicationWorkflows,
    );
  }
  return { ready: true };
}

// A publication may still be queued, complete or skipped. Hold on a
// cancellation, an infrastructure failure or any unknown provider state.
const PUBLICATION_STATE =
  /^(?:created|pending|running|started|waiting|waiting_on_deps|success|failure|skipped)$/u;

function completedMainChecks(pipeline: WoodpeckerPipeline): boolean {
  const { workflows } = pipeline;
  return (
    pipeline.branch === "main" &&
    (pipeline.status === "running" ||
      (pipeline.status === "failure" &&
        workflows.some((w) => w.state === "failure"))) &&
    workflows.some((w) => w.name === "verify") &&
    workflows.every((w) =>
      isMainPublicationWorkflow(w.name)
        ? PUBLICATION_STATE.test(w.state)
        : w.state === "success",
    )
  );
}

/** A historical failure is relevant only if the current push still runs its publication. */
export function publicationOnlyFailure(
  main: MainStatus,
  base: string,
): boolean {
  const { latest, lastVerdict } = main;
  if (
    main.headSha !== base ||
    latest?.commit !== base ||
    lastVerdict?.status !== "failure" ||
    lastVerdict.number > latest.number ||
    (lastVerdict.number === latest.number &&
      lastVerdict.commit !== latest.commit) ||
    !completedMainChecks(lastVerdict) ||
    !completedMainChecks(latest)
  )
    return false;
  // The red verdict can refer to an earlier push while the repair publishes.
  // Require the failed publication to exist on the current push as well.
  const failed = lastVerdict.workflows.filter((w) => w.state === "failure");
  return (
    failed.length > 0 &&
    failed.every((w) =>
      latest.workflows.some(
        (next) => next.name === w.name && next.state !== "skipped",
      ),
    )
  );
}
