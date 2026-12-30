#!/usr/bin/env bun

/**
 * Print the complete pipeline step model as JSON.
 *
 * The graph is generated rather than committed, so this is how an outside
 * checker such as the credential contract check sees every step, command and
 * grant without standing up the service.
 *
 * Images are placeholders. Nothing downstream inspects them, and resolving the
 * real ones would need network access and a commit to resolve them at.
 */

import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import type { CiImages } from "#src/images.ts";
import { completionStep } from "#src/pipeline/completion.ts";
import { routeSteps } from "#src/pipeline/routing.ts";
import { draftPreflightStep } from "#src/pipeline/draft.ts";
import { benchmarkSteps } from "#src/pipeline/benchmark.ts";
import { extendedSteps } from "#src/pipeline/extended.ts";
import {
  MaintenanceKindSchema,
  maintenanceSteps,
} from "#src/pipeline/maintenance.ts";
import { DISABLED_PERFORMANCE } from "#src/performance-config.ts";
import { performanceSteps } from "#src/pipeline/performance.ts";
import { ramScratchProfile } from "#src/pipeline/ram-scratch.ts";
import { trainGatesStep } from "#src/pipeline/lanes/train-gates.ts";
import { trainImageSmokeStep } from "#src/pipeline/lanes/train-image-smoke.ts";
import { WORKFLOW_CHECKOUT_TIER } from "#src/pipeline/emit.ts";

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
    "plexinc/pms-docker":
      "plexinc/pms-docker:1.43.4.10903-e5521bd8c-amd64@sha256:dbb879bf58c3fc56635f21ac48c32aa6853aaa23d4a57b102033b6dc6d2d9cee",
  },
};

const gateImage = `docker.io/shepherdjerred/woodpecker-config-extension@${PLACEHOLDER_DIGEST}`;
const steps = buildPipelineSteps({
  deliveryPublication: true,
  images: PLACEHOLDER_IMAGES,
  changedBase: "",
  imageReleaseBase: "",
});

// The extended tier's manual lane is not part of the selected graph, but its
// grants and requests must meet the same contracts. The request values are
// placeholders like the images: nothing downstream reads them.
const EXTENDED_REQUEST = { request: "0".repeat(32), source: "0".repeat(40) };
const extendedContext = {
  event: "manual",
  branch: "main",
  defaultBranch: "main",
  draft: false,
  extended: true,
};

// `--ram-workspace` routes the ordinary pull-request graph as the
// `woodpecker-ram-workspace-enabled` flag does: its workspace-heavy steps take
// the RAM workspace pool.
const prContext = {
  event: "pull_request",
  branch: "main",
  defaultBranch: "main",
  draft: false,
  ramWorkspace: Bun.argv.includes("--ram-workspace"),
};

// Include the dynamically appended verdict in admission and grant checks.
const routed = routeSteps(
  [
    ...steps,
    completionStep(steps, gateImage, "/app"),
    draftPreflightStep(PLACEHOLDER_IMAGES),
    // Merge trains only, so the graph above does not include them.
    trainGatesStep(PLACEHOLDER_IMAGES, "0".repeat(40)),
    trainImageSmokeStep(PLACEHOLDER_IMAGES, "0".repeat(40)),
  ],
  prContext,
  gateImage,
);
routed.push(
  ...routeSteps(
    extendedSteps(PLACEHOLDER_IMAGES, EXTENDED_REQUEST),
    extendedContext,
    gateImage,
  ),
);
// Temporal-dispatched maintenance has its own agent pool. Every kind's
// workflow meets the same grant contract and admission budget, and the
// budget check proves each routed pool has an agent.
routed.push(
  ...MaintenanceKindSchema.options.flatMap((kind) =>
    routeSteps(
      maintenanceSteps(PLACEHOLDER_IMAGES, kind),
      {
        event: "manual",
        branch: "main",
        defaultBranch: "main",
        draft: false,
        maintenance: true,
      },
      gateImage,
    ),
  ),
);
// Admission must cover the larger manual canary alongside ordinary workflows.
if (Bun.argv.includes("--include-canaries")) {
  routed.push(
    ...routeSteps(
      benchmarkSteps(
        PLACEHOLDER_IMAGES,
        {
          profile: "verify",
          variant: "candidate",
          cache: "cold",
          source: "0".repeat(40),
          feature: "scratch",
          main: false,
          trustDomain: "trusted",
        },
        { ...DISABLED_PERFORMANCE, scratch: true },
        gateImage,
      ),
      {
        event: "manual",
        branch: "ci-canary/admission-proof",
        defaultBranch: "main",
        draft: false,
        canary: true,
      },
    ),
    // Ordinary verify and browser lanes reserve their scratch profiles when
    // the RAM scratch flag is on.
    ...routeSteps(
      performanceSteps(
        steps.filter((step) => ramScratchProfile(step.key) !== undefined),
        { ...DISABLED_PERFORMANCE, scratch: true },
        false,
      ),
      prContext,
      gateImage,
    ),
    // The extended tier reserves verify's scratch allowance under its own key.
    ...routeSteps(
      performanceSteps(
        extendedSteps(PLACEHOLDER_IMAGES, EXTENDED_REQUEST),
        { ...DISABLED_PERFORMANCE, scratch: true },
        false,
      ),
      extendedContext,
      gateImage,
    ),
  );
}
// Inspect every container's own grants and maximum requests. Ordered containers
// share a workspace but never inherit the setup container's secrets. A
// workflow that checks out runs its clone pods first, one at a time. The
// emitter's checkout tier is the largest of them (emit.test.ts holds it to the
// emitted pods), and the admission check needs it to prove a reserve that
// holds a whole workflow.
const commands = routed.flatMap((step) => [
  step.skipClone === true || step.backend === "local"
    ? step
    : { ...step, checkout: WORKFLOW_CHECKOUT_TIER },
  ...(step.orderedSteps ?? []).map((command) => ({
    ...command,
    agentLabels: step.agentLabels,
  })),
]);
process.stdout.write(`${JSON.stringify(commands, null, 2)}\n`);
