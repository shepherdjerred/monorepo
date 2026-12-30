/**
 * Partition-scoped `pullRequestInclude` globs for `merge-train/*` when
 * `woodpecker-merge-train-browser-gate-enabled` is on (EXP-214).
 *
 * Deliberately excludes `bun.lock`, `package.json`, `turbo.json`, and
 * `GLOBAL_SELECTOR_INPUTS` so non-UI, backend-only, and homelab-only trains
 * never spawn Playwright pods. Aligned with
 * `ci/scripts/selection/playwright-partition.ts` and `playwright-targets.ts`.
 */

const SHARED_CONSOLE_UI_PATHS = [
  "packages/console-ui/**",
  "packages/console-client/**",
  "packages/console-server/**",
] as const;

/** `MEDIA_PACKAGES` (`media`, `tasknotes-web` + `tasknotes-server`, `delivery`). */
const MEDIA_TRAIN_INCLUDE = [
  "ci/ci-playwright/**",
  "packages/media/**",
  "packages/tasknotes-web/**",
  "packages/tasknotes-server/**",
  "packages/facet-protocol/**",
  "packages/delivery/**",
  ...SHARED_CONSOLE_UI_PATHS,
] as const;

/**
 * `APPS_PACKAGES` (`artifacts`, `tracker`, `console-audit` plus every console
 * audited by `console-audit` in `playwright-targets.ts`).
 */
const APPS_TRAIN_INCLUDE = [
  "ci/ci-playwright/**",
  "packages/artifacts/**",
  "packages/tracker/**",
  "packages/console-audit/**",
  "packages/alert-dashboard/**",
  "packages/charts/**",
  "packages/ci-cache/**",
  "packages/delivery/**",
  "packages/errors/**",
  "packages/feeds/**",
  "packages/flags/**",
  "packages/golink/**",
  "packages/mail/**",
  "packages/experiments/**",
  "packages/test-engine/**",
  "packages/analytics/**",
  ...SHARED_CONSOLE_UI_PATHS,
] as const;

/** Primary browser targets (all `PLAYWRIGHT_TARGETS` outside `apps` and `media`). */
const PRIMARY_TRAIN_INCLUDE = [
  "ci/ci-playwright/**",
  "packages/sjer.red/**",
  "packages/astro-opengraph-images/**",
  "packages/docs/wiki/**",
  "packages/alert-dashboard/**",
  "packages/orange/**",
  "packages/scout-for-lol/**",
  "packages/test-engine/**",
  "packages/flags/**",
  "packages/golink/**",
  "packages/mail/**",
  "packages/charts/**",
  "packages/ci-cache/**",
  "packages/storm-livemap/**",
  "packages/storm-theme/**",
  "packages/streambot/**",
  "packages/browser/**",
  "packages/errors/**",
  "packages/temporal/**",
  "packages/the-storm/tools/changelogs/**",
  ...SHARED_CONSOLE_UI_PATHS,
] as const;

export const MERGE_TRAIN_BROWSER_PARTITION_INCLUDE = {
  "playwright-e2e": PRIMARY_TRAIN_INCLUDE,
  "playwright-apps-e2e": APPS_TRAIN_INCLUDE,
  "playwright-media-e2e": MEDIA_TRAIN_INCLUDE,
} as const;
