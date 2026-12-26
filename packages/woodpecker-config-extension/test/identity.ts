import type { PipelineIdentity } from "#src/pipeline/emit.ts";
import type { CiImages } from "#src/images.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import type { AuthorizationResult } from "#src/authorization.ts";

/** `authorizePipeline`'s result for the owner, for tests that start past it. */
export const OWNER_AUTHORIZATION = {
  allowed: true,
  actorClass: "owner-controlled",
} as const satisfies AuthorizationResult;

/** `authorizePipeline`'s result for Renovate. */
export const HOSTED_AUTOMATION_AUTHORIZATION = {
  allowed: true,
  actorClass: "hosted-automation",
} as const satisfies AuthorizationResult;

/**
 * Pipeline identity used by emitter tests.
 *
 * Every field is stamped onto the generated pod metadata, so the values are
 * deliberately distinguishable from one another: a test asserting on the
 * commit label would still pass if the emitter wrote the branch there.
 */
export const TEST_IDENTITY: PipelineIdentity = {
  commit: "0123456789abcdef0123456789abcdef01234567",
  branch: "feature/telemetry",
  linkUrl: "https://github.com/shepherdjerred/monorepo/commit/0123456789ab",
  event: "push",
};

/**
 * Image set for tests that build the whole step model.
 *
 * The values only have to be well-formed; nothing under test resolves them.
 */
export const TEST_IMAGES: CiImages = {
  base: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
  playwright: `docker.io/shepherdjerred/ci-playwright@sha256:${"b".repeat(64)}`,
  catalog: {
    "aquasec/trivy": `aquasec/trivy:0.72.0@sha256:${"1".repeat(64)}`,
    "semgrep/semgrep": `semgrep/semgrep:1.170.0@sha256:${"2".repeat(64)}`,
    "texlive/texlive": `texlive/texlive:TL2024-historic@sha256:${"3".repeat(64)}`,
    "grafana/tempo": `grafana/tempo:3.0.3@sha256:${"4".repeat(64)}`,
    "mikefarah/yq": `mikefarah/yq:4.54.3@sha256:${"5".repeat(64)}`,
    "pgsty/silo": `pgsty/silo:RELEASE@sha256:${"6".repeat(64)}`,
    "plexinc/pms-docker": `plexinc/pms-docker:1.43.4.10903-e5521bd8c-amd64@sha256:${"c".repeat(64)}`,
  },
};

/** The whole step model, built from the fixtures above. */
export function testPipelineSteps() {
  return buildPipelineSteps({
    images: TEST_IMAGES,
    changedBase: "x",
    imageReleaseBase: "x",
  });
}
