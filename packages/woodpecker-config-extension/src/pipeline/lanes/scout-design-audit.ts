import type { CiImages } from "#src/images.ts";
import { GITHUB_DOWNLOAD } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL } from "#src/pipeline/cache.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";
import { BROWSER_TIER } from "#src/pipeline/tiers.ts";

/**
 * The Scout design audit (`@scout-for-lol/design-audit`): axe, rendered
 * contrast, 24px targets, layout, keyboard focus, same-origin errors and the
 * `toHaveScreenshot` goldens across the public site, the docs site and the
 * seeded app, in the pinned `ci-playwright` image.
 *
 * Two lanes share one command shape:
 *
 * - `scout-design-audit-nightly` is the complete 934-case matrix in 16
 *   sequential shards (`test:e2e:ci`). It is a workflow of the nightly
 *   extended request (`extended.ts`), and a red run fails that request.
 * - `scout-design-audit-<surface>` runs on a pull request that touches a
 *   surface: the golden routes of that surface on the desktop and mobile
 *   Chromium viewports, checked against the committed goldens and never
 *   updating them. A change to the shared design system or to the audit
 *   itself selects every surface.
 *
 * The audit boots its own servers (`scripts/run-ci.ts`) and needs no secrets
 * beyond the install token, so the browser lane's Turbo cache and artifact
 * handoff are not involved.
 */

export const SCOUT_DESIGN_AUDIT_NIGHTLY_KEY = "scout-design-audit-nightly";

const AUDIT_PACKAGE = "packages/scout-for-lol/packages/design-audit";
const SCOUT = "packages/scout-for-lol";

/**
 * The browser tier with the audit's memory: it boots Chromium, two Astro dev
 * servers, the Vite app, the Bun backend, PostgreSQL and the Temporal dev
 * server beside one Playwright worker. Measured 2026-12-10 running all 934
 * cases in this image (linux/amd64, emulated on Apple silicon): cgroup memory
 * peak 7.5 GiB per container, so 8Gi is requested. The limit is the reviewed
 * 16 GiB pod limit the audit was sized to under Buildkite.
 */
const NIGHTLY_TIER: ResourceTier = {
  ...BROWSER_TIER,
  memoryRequest: "8Gi",
  memoryLimit: "16Gi",
  ephemeralStorageRequest: "4Gi",
};

/**
 * Install, run the audit, then namespace and index its JUnit reports whether
 * or not it passed, so a red run is still attributable to its workspace.
 */
export function designAuditCommands(
  environment: Readonly<Record<string, string>>,
): string[] {
  const settings = Object.entries(environment).map(
    ([name, value]) => `${name}=${value}`,
  );
  return [
    // Postgres scope: the seeded app boots a local PostgreSQL cluster.
    "MISE_TOOLCHAIN_SCOPE=postgres . ci/scripts/toolchain.sh",
    `bash ${AUDIT_PACKAGE}/scripts/prepare-ci.sh`,
    // Playwright configs use CI=true for the JUnit reporter and one worker;
    // Woodpecker supplies CI=woodpecker by default.
    "export CI=true SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS=",
    "audit_status=0",
    `${[...settings, `bun --no-install run --cwd ${AUDIT_PACKAGE} test:e2e:ci`].join(" ")} || audit_status=$?`,
    "bun --no-install scripts/ci/namespace-playwright-reports.ts",
    "bun --no-install scripts/ci/write-ci-report-index.ts",
    'exit "$audit_status"',
  ];
}

const AUDIT_SECRETS = [GITHUB_DOWNLOAD] as const;
const AUDIT_VOLUMES = [BUN_CACHE, BUN_CACHE_CONTROL] as const;

/**
 * Inputs to every surface, including shared UI and data, audit checks and
 * goldens, CI bootstrap, and the browser image used to render the screenshots.
 */
const SHARED_INPUTS = [
  ...GLOBAL_SELECTOR_INPUTS,
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "turbo.json",
  "ci/ci-playwright/**",
  "ci/scripts/bun-install.sh",
  "ci/scripts/toolchain.sh",
  "scripts/ci/namespace-playwright-reports.ts",
  "scripts/ci/write-ci-report-index.ts",
  `${SCOUT}/packages/data/**`,
  `${SCOUT}/packages/design-system/**`,
  `${AUDIT_PACKAGE}/**`,
  `${SCOUT}/package.json`,
  `${SCOUT}/tsconfig.base.json`,
] as const;

const SURFACES = [
  {
    surface: "public",
    label: "Scout design audit (public site)",
    inputs: [
      `${SCOUT}/packages/frontend/**`,
      `${SCOUT}/packages/report/**`,
      "packages/astro-opengraph-images/**",
    ],
  },
  {
    surface: "docs",
    label: "Scout design audit (docs site)",
    inputs: [
      `${SCOUT}/packages/docs-site/**`,
      "packages/astro-opengraph-images/**",
    ],
  },
  {
    surface: "app",
    label: "Scout design audit (app)",
    // The seeded fixture and the routes the app serves live in the backend.
    inputs: [
      `${SCOUT}/packages/app/**`,
      `${SCOUT}/packages/backend/**`,
      `${SCOUT}/packages/report/**`,
      `${SCOUT}/scripts/dev/**`,
    ],
  },
] as const;

/**
 * The pull-request subset: one workflow per touched surface, so a docs-only
 * change never boots the seeded app. Check mode only; `playwright.config.ts`
 * refuses to write a golden under `CI=true`.
 */
export function scoutDesignAuditPullRequestSteps(images: CiImages): CiStep[] {
  return SURFACES.map(({ surface, label, inputs }) => ({
    key: `scout-design-audit-${surface}`,
    label,
    image: images.playwright,
    events: ["pull_request"],
    commands: designAuditCommands({
      SCOUT_DESIGN_AUDIT_SURFACES: surface,
      SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "true",
      SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-desktop,chromium-mobile",
      // One unsharded pass; the surface's golden routes are a small subset.
      SCOUT_DESIGN_AUDIT_SHARD_COUNT: "1",
    }),
    timeoutMinutes: 45,
    resources: BROWSER_TIER,
    volumes: AUDIT_VOLUMES,
    secrets: AUDIT_SECRETS,
    changed: { include: [...SHARED_INPUTS, ...inputs] },
  }));
}

/**
 * The complete audit, run as a workflow of the nightly extended request.
 *
 * It was a 16 GiB, 90-minute job under Buildkite: one Playwright worker per
 * shard (`playwright.config.ts`) because parallel browser contexts beside the
 * backend, the SPA and two Astro servers exceeded the pod's memory. The step
 * limit keeps that 16 GiB and the 90-minute bound leaves room for a cold run.
 */
export function scoutDesignAuditNightlyStep(images: CiImages): CiStep {
  return {
    key: SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
    label: "Scout design audit (nightly)",
    image: images.playwright,
    commands: designAuditCommands({}),
    timeoutMinutes: 120,
    // One nightly request runs at a time, like the other nightly workflows.
    concurrency: { limit: 1, group: SCOUT_DESIGN_AUDIT_NIGHTLY_KEY },
    resources: NIGHTLY_TIER,
    volumes: AUDIT_VOLUMES,
    secrets: AUDIT_SECRETS,
    dependsOn: [],
  };
}
