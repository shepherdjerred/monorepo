import { globalPaths } from "../migration-core.ts";

/** A change to any of these runs every browser target. */
export const ALL_TARGET_INPUTS = [
  // Site consumers use the same global inputs. A generator or handoff change
  // must select their tested artifact producers before deploy requests them.
  ...globalPaths,
  "ci/ci-playwright/",
  "packages/woodpecker-config-extension/src/pipeline/lanes/playwright.ts",
  "ci/scripts/bun-install.sh",
  "packages/ops-model/src/images/image-selection-lockfile.ts",
  "ci/scripts/selection/playwright-partition.ts",
  "ci/scripts/selection/playwright-install.ts",
  "ci/scripts/selection/playwright-comparison.ts",
  "ci/scripts/selection/playwright-gate-inputs.ts",
  "ci/scripts/selection/playwright-lock-inputs.ts",
  "ci/scripts/selection/playwright-baseline.ts",
  "ci/scripts/selectors/site-lane-paths.ts",
  "ci/scripts/selection/playwright-target-inputs.ts",
  "ci/scripts/selection/playwright-targets.ts",
  "ci/scripts/selection/run-playwright.ts",
  "ci/scripts/selectors/select-image-targets-workspaces.ts",
  "ci/scripts/toolchain.sh",
  ".mise.toml",
  "mise.lock",
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "scripts/ci-test-manifest.json",
  "patches/",
  "scripts/ci/ci-reporting.ts",
  "scripts/ci/verify/page-dates.ts",
  "scripts/ci/verify/toolchain.ts",
  "scripts/ci/test-manifest-schema.ts",
  "scripts/ci/namespace-playwright-reports.ts",
  "scripts/ci/write-ci-report-index.ts",
  "scripts/lib/json.ts",
  "turbo.json",
] as const;
