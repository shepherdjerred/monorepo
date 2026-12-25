import type { CiImages } from "#src/images.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE } from "#src/pipeline/cache.ts";
import {
  GIT_MAINTENANCE_OFF,
  SHALLOW_HISTORY_DEPTH,
} from "#src/pipeline/git-history.ts";
import { GITHUB_DOWNLOAD } from "#src/pipeline/lanes/tofu.ts";
import { mergeTrainBaseCommands } from "#src/pipeline/merge/train-ref.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { MEDIUM_TIER } from "#src/pipeline/tiers.ts";
import {
  TURBO_CACHE_TOKEN,
  TURBO_REMOTE_CACHE_ENVIRONMENT,
} from "#src/pipeline/turbo-cache.ts";

/**
 * Names the member that breaks a cheap root gate, so Hub takes that one out of
 * the Merge Train instead of splitting it. `verify` runs the same gates; this
 * step adds who is at fault. Hub's merge worker reads the last log line and
 * finds the step by this key (`TRAIN_GATES_STEP` in ops-model).
 */
export function trainGatesStep(images: CiImages, baseSha: string): CiStep {
  const depth = SHALLOW_HISTORY_DEPTH.toString();
  return {
    key: "train-gates",
    label: "find the PR that breaks a root gate",
    image: images.base,
    commands: [
      ". ci/scripts/toolchain.sh",
      "ci/scripts/bun-install.sh --frozen-lockfile",
      ...GIT_MAINTENANCE_OFF,
      `git fetch --no-tags --depth=${depth} origin "$CI_REPO_DEFAULT_BRANCH"`,
      'git update-ref "refs/remotes/origin/$CI_REPO_DEFAULT_BRANCH" FETCH_HEAD',
      ...mergeTrainBaseCommands(baseSha),
      // `verify` writes the same entries; this step only reads them.
      'export TURBO_CACHE="remote:r"',
      "bun --no-install scripts/ci/train-gates/index.ts",
    ],
    environment: { ...TURBO_REMOTE_CACHE_ENVIRONMENT },
    timeoutMinutes: 15,
    resources: MEDIUM_TIER,
    events: ["pull_request"],
    secrets: [GITHUB_DOWNLOAD, TURBO_CACHE_TOKEN],
    volumes: [BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE],
  };
}
