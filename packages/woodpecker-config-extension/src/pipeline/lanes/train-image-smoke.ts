import type { CiImages } from "#src/images.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL } from "#src/pipeline/cache.ts";
import {
  GIT_MAINTENANCE_OFF,
  mergeTrainBaseCommands,
} from "#src/pipeline/git-history.ts";
import {
  DOCKERHUB_READ,
  DOCKERHUB_READ_LOGIN,
} from "#src/pipeline/lanes/registry.ts";
import { GITHUB_DOWNLOAD } from "#src/pipeline/lanes/tofu.ts";
import { TRAIN_IMAGE_SMOKE_INCLUDE } from "#src/pipeline/lanes/train-image-smoke-paths.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { IMAGE_ORCHESTRATION_TIER } from "#src/pipeline/tiers.ts";

const SMOKE_CADDYFILE_PATH = "/tmp/caddyfile.generated";

/**
 * Non-push Docker/AOT smoke build for affected images on `merge-train/*`
 * (EXP-214). Holds only registry read credentials (never publish or Delivery
 * tokens) and keeps `PUSH_CACHE=false` so BuildKit writes stay bounded.
 */
export function trainImageSmokeStep(images: CiImages, baseSha: string): CiStep {
  return {
    key: "train-image-smoke",
    label: "smoke-build affected images",
    image: images.base,
    environment: {
      CI_RELEASE_NUMBER: "0",
      PUSH_CACHE: "false",
    },
    commands: [
      "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/root-scripts' --filter homelab --filter '@homelab/cdk8s' --production",
      "MISE_TOOLCHAIN_SCOPE=automation . ci/scripts/toolchain.sh",
      ...GIT_MAINTENANCE_OFF,
      ...mergeTrainBaseCommands(baseSha, "parent"),
      DOCKERHUB_READ_LOGIN,
      `bun --no-install packages/homelab/src/cdk8s/scripts/generate-caddyfile.ts ${SMOKE_CADDYFILE_PATH}`,
      `CADDYFILE_SMOKE_PATH=${SMOKE_CADDYFILE_PATH} bun --no-install ci/scripts/images/bake-images.ts --affected`,
    ],
    timeoutMinutes: 45,
    resources: IMAGE_ORCHESTRATION_TIER,
    events: ["pull_request"],
    concurrency: { limit: 1, group: "train-image-smoke" },
    changed: { include: TRAIN_IMAGE_SMOKE_INCLUDE },
    secrets: [GITHUB_DOWNLOAD, DOCKERHUB_READ],
    volumes: [BUN_CACHE, BUN_CACHE_CONTROL],
  };
}
